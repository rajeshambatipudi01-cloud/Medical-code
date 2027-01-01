import type { Icd10CmIndex } from './icdIndex.ts';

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

interface MedZRule {
  pattern: RegExp;
  label: string;
  code: string;
  guideline: string;
}

// Verified FY2027 long-term drug therapy Z-codes mapped to common homecare medications
const MEDICATION_Z_RULES: MedZRule[] = [
  {
    pattern: /\b(?:insulin|lantus|humalog|novolog|basaglar|levemir|tresiba|toujeo)\b/i,
    label: 'Insulin therapy',
    code: 'Z79.4',
    guideline: 'ICD-10-CM Section I.C.4.a.3 — Report Z79.4 for long-term (current) use of insulin.',
  },
  {
    pattern: /\b(?:metformin|glimepiride|glipizide|glyburide|sitagliptin|empagliflozin|dapagliflozin|canagliflozin|pioglitazone|januvia|jardiance|farxiga)\b/i,
    label: 'Oral hypoglycemic drug',
    code: 'Z79.84',
    guideline: 'ICD-10-CM Section I.C.4.a.3 — Report Z79.84 for long-term (current) use of oral hypoglycemic drugs.',
  },
  {
    pattern: /\b(?:semaglutide|ozempic|liraglutide|victoza|dulaglutide|trulicity|exenatide|tirzepatide|mounjaro)\b/i,
    label: 'Injectable non-insulin antidiabetic',
    code: 'Z79.85',
    guideline: 'ICD-10-CM FY2027 E11 Use Additional Code — Report Z79.85 for injectable non-insulin antidiabetic drugs.',
  },
  {
    pattern: /\b(?:warfarin|coumadin|apixaban|eliquis|rivaroxaban|xarelto|edoxaban|dabigatran|pradaxa)\b/i,
    label: 'Anticoagulant therapy',
    code: 'Z79.01',
    guideline: 'ICD-10-CM Guideline — Report Z79.01 for long-term (current) use of anticoagulants.',
  },
  {
    pattern: /\b(?:aspirin|ecotrin|baby asa)\b/i,
    label: 'Long-term aspirin therapy',
    code: 'Z79.82',
    guideline: 'ICD-10-CM Guideline — Report Z79.82 specifically for long-term (current) use of aspirin.',
  },
  {
    pattern: /\b(?:clopidogrel|plavix|ticagrelor|brilinta|prasugrel|effient)\b/i,
    label: 'Antithrombotic / antiplatelet therapy',
    code: 'Z79.02',
    guideline: 'ICD-10-CM Guideline — Report Z79.02 for long-term (current) use of antithrombotics/antiplatelets (non-aspirin).',
  },
  {
    pattern: /\b(?:prednisone|methylprednisolone|dexamethasone|hydrocortisone)\b/i,
    label: 'Systemic steroid therapy',
    code: 'Z79.52',
    guideline: 'ICD-10-CM Guideline — Report Z79.52 for long-term (current) use of systemic steroids.',
  },
  {
    pattern: /\b(?:oxycodone|hydrocodone|morphine|fentanyl|hydromorphone|tramadol|methadone)\b/i,
    label: 'Opiate analgesic therapy',
    code: 'Z79.891',
    guideline: 'ICD-10-CM Guideline — Report Z79.891 when long-term (current) use of opiate analgesic is documented.',
  },
  {
    pattern: /\b(?:oxygen therapy|nasal cannula|\b\d+\s*l\s*(?:o2|oxygen|nc))\b/i,
    label: 'Supplemental oxygen',
    code: 'Z99.81',
    guideline: 'ICD-10-CM Guideline — Consider Z99.81 when dependence on supplemental oxygen affects care.',
  },
  {
    pattern: /\b(?:pacemaker|dual[- ]chamber pacemaker|permanent pacemaker)\b/i,
    label: 'Cardiac pacemaker status',
    code: 'Z95.0',
    guideline: 'ICD-10-CM Guideline — Report Z95.0 for presence of cardiac pacemaker when relevant to care.',
  },
  {
    pattern: /\b(?:cabg|coronary artery bypass)\b/i,
    label: 'Coronary bypass graft status',
    code: 'Z95.1',
    guideline: 'ICD-10-CM Guideline — Report Z95.1 for presence of aortocoronary bypass graft.',
  },
  {
    pattern: /\b(?:coronary stent|pci stent|drug[- ]eluting stent)\b/i,
    label: 'Coronary angioplasty/stent status',
    code: 'Z95.5',
    guideline: 'ICD-10-CM Guideline — Report Z95.5 for presence of coronary angioplasty implant and graft.',
  },
  {
    pattern: /\b(?:hemodialysis|peritoneal dialysis|dialysis dependent|on dialysis)\b/i,
    label: 'Renal dialysis dependence',
    code: 'Z99.2',
    guideline: 'ICD-10-CM Guideline — Report Z99.2 for dependence on renal dialysis.',
  },
  {
    pattern: /\b(?:wheelchair[- ]bound|wheelchair[- ]dependent|uses wheelchair)\b/i,
    label: 'Wheelchair dependence',
    code: 'Z99.3',
    guideline: 'ICD-10-CM Guideline — Report Z99.3 for dependence on wheelchair affecting mobility/care.',
  },
];

function ckdStageFromCodes(raws: string[]): '1_4' | '5_esrd' | null {
  for (const r of raws) {
    if (r === 'N185' || r === 'N186') return '5_esrd';
    if (r.startsWith('N181') || r.startsWith('N182') || r.startsWith('N183') || r.startsWith('N184') || r === 'N189') {
      return '1_4';
    }
  }
  return null;
}

export function analyzeCombinationAndCompanionHints(
  index: Icd10CmIndex,
  codes: string[],
  noteText = '',
): CombinationHint[] {
  const hints: CombinationHint[] = [];
  const raws = codes.map((c) => c.trim().toUpperCase().replace(/\./g, '')).filter(Boolean);
  const rawSet = new Set(raws);

  const pushVerified = (
    id: string,
    kind: CombinationHint['kind'],
    suggestedCode: string,
    replaceCodes: string[],
    guideline: string,
    reason: string,
    triggerSource: string,
  ) => {
    const looked = index.getByCode(suggestedCode);
    if (!looked) return;
    if (rawSet.has(looked.record.rawCode)) return;
    hints.push({
      id,
      kind,
      guideline,
      reason,
      replaceCodes,
      suggestedCode: looked.record.code,
      suggestedTitle: looked.record.longDesc,
      billable: looked.record.billable,
      triggerSource,
    });
  };

  const hasHtn = raws.some((r) => r === 'I10');
  const hfCodes = raws.filter((r) => r.startsWith('I50'));
  const ckdCodes = raws.filter((r) => r.startsWith('N18'));
  const ckdBucket = ckdStageFromCodes(ckdCodes);
  const htnCodeFormatted = 'I10';

  // 1. Hypertensive heart & chronic kidney disease (I13.x) — beats coding I10 + I50 + N18 separately
  if (hasHtn && hfCodes.length > 0 && ckdBucket) {
    const target = ckdBucket === '5_esrd' ? 'I13.2' : 'I13.0';
    pushVerified(
      'combo-i13',
      'combination_swap',
      target,
      [htnCodeFormatted],
      'ICD-10-CM Section I.C.9.a.3 (Hypertensive Heart & CKD)',
      `Official "with" assumption links hypertension (I10), heart failure (${hfCodes.join(', ')}), and CKD (${ckdCodes.join(', ')}). Replace I10 with ${target} and keep the specific heart failure and CKD stage codes as secondary.`,
      'I10 + I50.x + N18.x',
    );
  } else if (hasHtn && hfCodes.length > 0) {
    // 2. Hypertensive heart disease with heart failure (I11.0)
    pushVerified(
      'combo-i110',
      'combination_swap',
      'I11.0',
      [htnCodeFormatted],
      'ICD-10-CM Section I.C.9.a.1 (Hypertensive Heart Disease)',
      `Official "with" assumption presumes a causal link between hypertension (I10) and heart failure (${hfCodes.join(', ')}). Replace I10 with I11.0 and sequence the specific I50.x code additionally.`,
      'I10 + I50.x',
    );
  } else if (hasHtn && ckdBucket) {
    // 3. Hypertensive CKD (I12.x)
    const target = ckdBucket === '5_esrd' ? 'I12.0' : 'I12.9';
    pushVerified(
      'combo-i12',
      'combination_swap',
      target,
      [htnCodeFormatted],
      'ICD-10-CM Section I.C.9.a.2 (Hypertensive CKD)',
      `Official "with" assumption presumes a causal link between hypertension (I10) and CKD (${ckdCodes.join(', ')}). Replace I10 with ${target} and keep the specific N18.x stage code additionally.`,
      'I10 + N18.x',
    );
  }

  // 4. Type 2 diabetes + CKD combination check (E11.22)
  const hasT2dm = raws.some((r) => r.startsWith('E11'));
  const hasE1122 = raws.includes('E1122');
  const hasE119 = raws.includes('E119');
  if (hasT2dm && ckdCodes.length > 0 && !hasE1122) {
    pushVerified(
      'combo-e1122',
      hasE119 ? 'combination_swap' : 'add_companion',
      'E11.22',
      hasE119 ? ['E11.9'] : [],
      'ICD-10-CM Section I.C.4.a (Diabetes Mellitus with CKD)',
      `Official "with" assumption links type 2 diabetes and CKD (${ckdCodes.join(', ')}). Use E11.22 (plus the N18.x stage code) instead of E11.9.`,
      'E11.x + N18.x',
    );
  }

  // 5. Companion Z-codes derived from medication / clinical note text
  if (noteText.trim()) {
    for (const rule of MEDICATION_Z_RULES) {
      const m = rule.pattern.exec(noteText);
      if (!m) continue;
      // Scope drug therapy Z79.4 / Z79.84 / Z79.85 relevance when diabetes is present (or always show for anticoagulant/oxygen)
      const isDmDrug = rule.code === 'Z79.4' || rule.code === 'Z79.84' || rule.code === 'Z79.85';
      if (isDmDrug && !raws.some((r) => r.startsWith('E08') || r.startsWith('E09') || r.startsWith('E10') || r.startsWith('E11') || r.startsWith('E13'))) {
        continue;
      }
      pushVerified(
        `companion-${rule.code.toLowerCase()}`,
        'add_companion',
        rule.code,
        [],
        rule.guideline,
        `Documented "${m[0]}" in clinical note (${rule.label}). Add ${rule.code} if long-term current use is confirmed by the clinician.`,
        m[0],
      );
    }
  }

  return hints;
}
