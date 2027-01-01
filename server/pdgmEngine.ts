import type { Icd10CmIndex } from './icdIndex.ts';

export interface PdgmComorbidityPair {
  id: string;
  label: string;
  severity: 'high' | 'low';
  codes: string[];
  rationale: string;
}

export interface OasisReadinessItem {
  id: string;
  label: string;
  found: boolean;
  detail: string;
}

export interface PdgmAnalysis {
  primaryCode: string | null;
  clinicalGroup: string;
  clinicalGroupShort: string;
  groupRationale: string;
  m1021Acceptable: boolean;
  m1021Issue: string | null;
  comorbidityAdjustment: 'None' | 'Low' | 'High';
  comorbidityPairs: PdgmComorbidityPair[];
  oasisReadiness: OasisReadinessItem[];
  readinessFoundCount: number;
  readinessTotalCount: number;
  disclaimer: string;
}

export interface CodeLike {
  code: string;
  title: string;
  billable: boolean;
  hasCodeFirst: boolean;
}

function raw(code: string): string {
  return code.trim().toUpperCase().replace(/\./g, '');
}

function classifyPdgmGroup(primary: CodeLike | undefined, allRaws: string[]): {
  group: string;
  short: string;
  rationale: string;
} {
  if (!primary) {
    return {
      group: 'Unassigned (No M1021 primary diagnosis)',
      short: 'Unassigned',
      rationale: 'Add at least one billable ICD-10-CM primary diagnosis to classify the Home Health PDGM clinical grouping.',
    };
  }
  const r = raw(primary.code);

  if (r.startsWith('Z9911') || r.startsWith('Z93')) {
    return {
      group: 'Complex Nursing Interventions',
      short: 'Complex Nursing',
      rationale: `Primary code ${primary.code} indicates ventilator, ostomy, or complex skilled nursing management.`,
    };
  }
  if (
    r.startsWith('L89') ||
    r.startsWith('L97') ||
    r.startsWith('L984') ||
    r.startsWith('T813') ||
    r.startsWith('E11621') ||
    r.startsWith('E10621') ||
    (/^S\d{2}1/.test(r) && /wound|laceration|ulcer/i.test(primary.title))
  ) {
    return {
      group: 'Wounds',
      short: 'Wounds',
      rationale: `Primary code ${primary.code} represents an active pressure, venous, diabetic, or surgical wound requiring skilled wound care.`,
    };
  }
  if (r.startsWith('Z47') || r.startsWith('Z48') || r.startsWith('Z96')) {
    return {
      group: 'MMTA - Surgical Aftercare',
      short: 'MMTA · Surgical',
      rationale: `Primary code ${primary.code} reflects post-surgical or prosthetic aftercare under MMTA.`,
    };
  }
  if (r.startsWith('G') || r.startsWith('I60') || r.startsWith('I61') || r.startsWith('I62') || r.startsWith('I63') || r.startsWith('I65') || r.startsWith('I66') || r.startsWith('I67') || r.startsWith('I69')) {
    return {
      group: 'Neuro Rehabilitation',
      short: 'Neuro Rehab',
      rationale: `Primary code ${primary.code} maps to neurological or cerebrovascular rehabilitation care.`,
    };
  }
  if (r.startsWith('M') || r.startsWith('S72') || r.startsWith('S82') || r.startsWith('S42') || r.startsWith('S52') || r.startsWith('S32')) {
    return {
      group: 'Musculoskeletal Rehabilitation',
      short: 'MS Rehab',
      rationale: `Primary code ${primary.code} maps to musculoskeletal disorder or fracture rehabilitation.`,
    };
  }
  if (r.startsWith('F')) {
    return {
      group: 'Behavioral Health Care',
      short: 'Behavioral Health',
      rationale: `Primary code ${primary.code} falls within the mental, behavioral, and neurodevelopmental chapter (F01–F99).`,
    };
  }
  if (r.startsWith('I')) {
    return {
      group: 'MMTA - Cardiac and Circulatory',
      short: 'MMTA · Cardiac',
      rationale: `Primary code ${primary.code} is a cardiac/circulatory condition managed under Medication Management, Teaching, and Assessment (MMTA).`,
    };
  }
  if (r.startsWith('E')) {
    return {
      group: 'MMTA - Endocrine',
      short: 'MMTA · Endocrine',
      rationale: `Primary code ${primary.code} is an endocrine/metabolic diagnosis (e.g. diabetes, thyroid) under MMTA.`,
    };
  }
  if (r.startsWith('J')) {
    return {
      group: 'MMTA - Respiratory',
      short: 'MMTA · Respiratory',
      rationale: `Primary code ${primary.code} is a respiratory condition (e.g. COPD, pneumonia) under MMTA.`,
    };
  }
  if (r.startsWith('K') || r.startsWith('N')) {
    return {
      group: 'MMTA - Gastrointestinal Tract and Genitourinary System',
      short: 'MMTA · GI/GU',
      rationale: `Primary code ${primary.code} falls in the GI (K00–K95) or GU/Renal (N00–N99) chapter under MMTA.`,
    };
  }
  if (r.startsWith('A') || r.startsWith('B') || r.startsWith('C') || r.startsWith('D')) {
    return {
      group: 'MMTA - Infectious Disease, Neoplasms, and Blood-Forming Diseases',
      short: 'MMTA · Inf/Onc/Hem',
      rationale: `Primary code ${primary.code} falls in infectious disease, neoplasm, or hematologic disease categories under MMTA.`,
    };
  }

  // Fallback check if ventilator/feeding tube appears anywhere in secondary codes
  if (allRaws.some((c) => c.startsWith('Z9911'))) {
    return {
      group: 'Complex Nursing Interventions',
      short: 'Complex Nursing',
      rationale: 'Secondary ventilator dependence (Z99.11) present; verify whether primary diagnosis qualifies for Complex Nursing.',
    };
  }

  return {
    group: 'MMTA - Other',
    short: 'MMTA · Other',
    rationale: `Primary code ${primary.code} defaults to MMTA - Other pending official CMS grouper confirmation.`,
  };
}

function detectComorbidityPairs(codes: CodeLike[]): PdgmComorbidityPair[] {
  const raws = codes.map((c) => raw(c.code));
  const findByPrefix = (prefixes: string[]) =>
    codes
      .filter((c) => {
        const r = raw(c.code);
        return prefixes.some((p) => r.startsWith(p));
      })
      .map((c) => c.code);

  const pairs: PdgmComorbidityPair[] = [];
  const dm = findByPrefix(['E08', 'E09', 'E10', 'E11', 'E13']);
  const hf = findByPrefix(['I50']);
  const ckd = findByPrefix(['N18']);
  const copd = findByPrefix(['J44', 'J43', 'J45']);
  const htnCombo = findByPrefix(['I11', 'I12', 'I13']);
  const wounds = findByPrefix(['L89', 'L97', 'L984', 'E11621']);
  const vasc = findByPrefix(['I70', 'I73', 'I872', 'I83']);
  const afib = findByPrefix(['I48']);
  const anticoag = findByPrefix(['Z7901']);
  const neuro = findByPrefix(['I63', 'I69', 'G20', 'G35', 'G81', 'G82']);
  const wheel = findByPrefix(['Z993']);
  const o2 = findByPrefix(['Z9981']);
  const dialysis = findByPrefix(['Z992']);

  if (dm.length > 0 && hf.length > 0) {
    pairs.push({
      id: 'pair-dm-hf',
      label: 'Diabetes + Heart Failure',
      severity: 'high',
      codes: [dm[0], hf[0]],
      rationale: 'Cardiometabolic interaction raises Home Health monitoring, medication teaching, and hospitalization risk.',
    });
  }
  if (dm.length > 0 && ckd.length > 0) {
    pairs.push({
      id: 'pair-dm-ckd',
      label: 'Diabetes + Chronic Kidney Disease',
      severity: 'high',
      codes: [dm[0], ckd[0]],
      rationale: 'Requires combined glycemic/renal coding (E11.22 + N18.x) and tight medication safety oversight.',
    });
  }
  if (hf.length > 0 && ckd.length > 0) {
    pairs.push({
      id: 'pair-hf-ckd',
      label: 'Heart Failure + CKD (Cardiorenal)',
      severity: 'high',
      codes: [hf[0], ckd[0]],
      rationale: 'Cardiorenal overlap triggers fluid balance, diuretic dosing, and lab review scrutiny.',
    });
  }
  if (htnCombo.length > 0 && (hf.length > 0 || ckd.length > 0)) {
    pairs.push({
      id: 'pair-htn-combo',
      label: 'Hypertensive Heart / CKD Combination',
      severity: 'low',
      codes: [htnCombo[0], ...(hf[0] ? [hf[0]] : []), ...(ckd[0] ? [ckd[0]] : [])],
      rationale: 'Causal combination code properly replaces standalone I10 per ICD-10-CM Section I.C.9.',
    });
  }
  if (copd.length > 0 && hf.length > 0) {
    pairs.push({
      id: 'pair-copd-hf',
      label: 'COPD / Respiratory + Heart Failure',
      severity: 'high',
      codes: [copd[0], hf[0]],
      rationale: 'Dual cardiopulmonary disease increases acute exacerbation and dyspnea monitoring complexity.',
    });
  }
  if (copd.length > 0 && o2.length > 0) {
    pairs.push({
      id: 'pair-copd-o2',
      label: 'Respiratory Disease + Supplemental O2',
      severity: 'low',
      codes: [copd[0], o2[0]],
      rationale: 'Oxygen dependence (Z99.81) documents elevated respiratory support acuity.',
    });
  }
  if (wounds.length > 0 && (dm.length > 0 || vasc.length > 0)) {
    pairs.push({
      id: 'pair-wound-dm',
      label: 'Wound / Ulcer + Diabetes or Vascular Disease',
      severity: 'high',
      codes: [wounds[0], dm[0] ?? vasc[0]],
      rationale: 'Impaired microvascular healing warrants combined wound/metabolic care planning and staging verification.',
    });
  }
  if (afib.length > 0 && anticoag.length > 0) {
    pairs.push({
      id: 'pair-afib-ac',
      label: 'Atrial Fibrillation + Long-Term Anticoagulant',
      severity: 'low',
      codes: [afib[0], anticoag[0]],
      rationale: 'High-risk bleeding/INR monitoring justifies skilled nursing teaching and Z79.01 capture.',
    });
  }
  if (ckd.length > 0 && dialysis.length > 0) {
    pairs.push({
      id: 'pair-ckd-dialysis',
      label: 'CKD + Renal Dialysis Dependence',
      severity: 'high',
      codes: [ckd[0], dialysis[0]],
      rationale: 'Dialysis status (Z99.2) signals high nursing/infection-prevention oversight.',
    });
  }
  if (neuro.length > 0 && wheel.length > 0) {
    pairs.push({
      id: 'pair-neuro-wheel',
      label: 'Neurologic Deficit + Wheelchair Dependence',
      severity: 'low',
      codes: [neuro[0], wheel[0]],
      rationale: 'Functional mobility limitation supports therapy/skin-integrity prevention goals.',
    });
  }

  // Deduplicate by id
  const seen = new Set<string>();
  return pairs.filter((p) => {
    if (seen.has(p.id)) return false;
    seen.add(p.id);
    return true;
  }).filter((p) => p.codes.length >= 2 && !raws.every(() => false));
}

function checkM1021Acceptability(codes: CodeLike[]): { acceptable: boolean; issue: string | null } {
  const primary = codes[0];
  if (!primary) return { acceptable: false, issue: 'No primary diagnosis assigned in M1021.' };
  const r = raw(primary.code);
  if (!primary.billable) {
    return { acceptable: false, issue: `${primary.code} is a non-billable header code and cannot be submitted in M1021.` };
  }
  if (r.startsWith('Z79')) {
    return { acceptable: false, issue: `Long-term drug therapy code ${primary.code} is never acceptable as Primary (M1021). Move to M1023.` };
  }
  if (primary.hasCodeFirst) {
    return { acceptable: false, issue: `${primary.code} carries a CDC Code First rule — verify the underlying etiology is sequenced first in M1021.` };
  }
  if (/^[ST]/.test(r) && r.length === 7 && r.endsWith('A')) {
    return { acceptable: false, issue: `${primary.code} ends in 7th character "A" (initial encounter). Confirm routine healing "D" for Home Health aftercare.` };
  }
  if (r.startsWith('R') && codes.some((c) => !raw(c.code).startsWith('R') && !raw(c.code).startsWith('Z'))) {
    return { acceptable: false, issue: `Symptom code ${primary.code} is in M1021 while definitive diagnoses exist in M1023. Consider sequencing the definitive cause first.` };
  }
  return { acceptable: true, issue: null };
}

function evaluateOasisReadiness(noteText: string): OasisReadinessItem[] {
  const text = noteText || '';
  return [
    {
      id: 'homebound',
      label: 'Homebound status & taxing effort',
      found: /\b(?:homebound|taxing effort|considerable and taxing effort|unable to leave|requires[^.]{0,100}assistance[^.]{0,100}leave|assistance from another person to leave|leaving home|walker|cane|wheelchair)\b/i.test(text),
      detail: 'Documents Medicare homebound eligibility criteria (Criterion 1 & 2).',
    },
    {
      id: 'skilled-need',
      label: 'Skilled discipline need (RN / PT / OT / SLP)',
      found: /\b(?:skilled nursing|sn |rn |pt |physical therapy|ot |occupational therapy|slp |speech therapy|wound care|home health)\b/i.test(text),
      detail: 'Identifies reasonable and necessary skilled home health intervention.',
    },
    {
      id: 'f2f',
      label: 'Face-to-Face / Certification / Referral date',
      found: /\b(?:face[- ]to[- ]face|f2f|certif|soc |start of care|discharge date|visit date|referral)\b/i.test(text),
      detail: 'Required CMS F2F encounter within 90 days prior or 30 days after Start of Care.',
    },
    {
      id: 'plan-of-care',
      label: 'Plan of care / Physician orders',
      found: /\b(?:plan of care|physician.{0,40}orders?|orders? are on file|orders?:|continue.{0,80}(?:nursing|therapy|wound|medication)|monitor|teaching|educat|instruct|titrate|frequency|twice weekly)\b/i.test(text),
      detail: 'Links documented diagnoses to active care plan orders (485 / CMS-485).',
    },
    {
      id: 'medications',
      label: 'Medication reconciliation / Dosages',
      found: /\b(?:medication|meds:|mg|mcg|units|po |bid|tid|daily|prn|inhaler|insulin|warfarin|apixaban|metformin)\b/i.test(text),
      detail: 'Supports OASIS-E2 M2001/M2010 high-risk drug reconciliation and Z79 coding.',
    },
    {
      id: 'vitals',
      label: 'Objective vitals / Clinical measurements',
      found: /\b(?:bp\s*\d{2,3}\/\d{2,3}|hr\s*\d{2,3}|spo2|o2\s*sat|temp|weight|\d+\s*lbs|\d+\s*kg|blood glucose|a1c|hba1c)\b/i.test(text),
      detail: 'Provides objective clinical support for primary and comorbid severity.',
    },
    {
      id: 'functional',
      label: 'Functional / Mobility / Fall-risk status',
      found: /\b(?:adl|ambulat|unsteady gait|gait|transfer|fall risk|falls|balance|mobility|reduced endurance|bedbound|wheelchair|walker|cane|requires assistance)\b/i.test(text),
      detail: 'Supports OASIS-E2 GG0130/GG0170 functional impairment scoring.',
    },
  ];
}

export function analyzePdgmAndOasis(
  index: Icd10CmIndex,
  codes: CodeLike[],
  noteText: string,
): PdgmAnalysis {
  const enriched: CodeLike[] = codes.map((c) => {
    const looked = index.getByCode(c.code);
    return looked
      ? {
          code: looked.record.code,
          title: looked.record.longDesc,
          billable: looked.record.billable,
          hasCodeFirst: c.hasCodeFirst || looked.rules.codeFirst.length > 0,
        }
      : c;
  });

  const primary = enriched[0];
  const allRaws = enriched.map((c) => raw(c.code));
  const grp = classifyPdgmGroup(primary, allRaws);
  const m1021 = checkM1021Acceptability(enriched);
  const pairs = detectComorbidityPairs(enriched);
  const hasHigh = pairs.some((p) => p.severity === 'high');
  const comorbidityAdjustment: PdgmAnalysis['comorbidityAdjustment'] = hasHigh
    ? 'High'
    : pairs.length > 0
      ? 'Low'
      : 'None';

  const oasisReadiness = evaluateOasisReadiness(noteText);
  const readinessFoundCount = oasisReadiness.filter((i) => i.found).length;

  return {
    primaryCode: primary?.code ?? null,
    clinicalGroup: grp.group,
    clinicalGroupShort: grp.short,
    groupRationale: grp.rationale,
    m1021Acceptable: m1021.acceptable,
    m1021Issue: m1021.issue,
    comorbidityAdjustment,
    comorbidityPairs: pairs,
    oasisReadiness,
    readinessFoundCount,
    readinessTotalCount: oasisReadiness.length,
    disclaimer:
      'Reference grouping preview derived from CMS Home Health PDGM clinical chapters and OASIS-E2 readiness signals. Final HIPPS codes and reimbursement require an official CMS PDGM Grouper.',
  };
}
