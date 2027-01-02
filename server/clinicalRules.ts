import {
  buildNonActiveSectionMap,
  isPrecededByStatus,
  parseDocumentLines,
  detectLaterality,
  type AssertionStatus,
} from './extractor.ts';

export interface RuleFinding {
  code: string;
  concept: string;
  method: 'clinical_rule' | 'combination_rule' | 'guideline_default' | 'medication_rule';
  confidence: number;
  status: AssertionStatus;
  sourceLocation: string;
  verbatimQuote: string;
  rationale: string;
  suppressesCodes?: string[];
  queryHint?: string;
}

export interface ExcludedFinding {
  phrase: string;
  status: AssertionStatus;
  reason: string;
  sourceLocation: string;
  verbatimQuote: string;
}

interface PatternRule {
  id: string;
  pattern: RegExp;
  code: string | ((match: RegExpExecArray, fullText: string, ctx: DocumentFlags) => string | null);
  concept: string | ((match: RegExpExecArray, code: string) => string);
  method?: RuleFinding['method'];
  confidence?: number;
  rationale: string | ((code: string) => string);
  suppresses?: string[];
  queryHint?: string;
  /** Permit historical wording (e.g., "s/p", "history of") for permanent status codes such as Z96.6x implants. Negated/family/uncertain/allergy guards remain strictly enforced. */
  allowHistorical?: boolean;
}

interface DocumentFlags {
  hasT2dm: boolean;
  hasT1dm: boolean;
  hasHtn: boolean;
  hasHf: boolean;
  ckdCode: string | null;
  ckdIsSevere: boolean; // stage 5 or ESRD
}

function resolvePressureUlcerCode(site: string, stageRaw: string): { code: string; label: string } | null {
  const s = stageRaw.toLowerCase().trim();
  const stageDigit =
    s === '1' || s === 'i' || s === 'one'
      ? '1'
      : s === '2' || s === 'ii' || s === 'two'
        ? '2'
        : s === '3' || s === 'iii' || s === 'three'
          ? '3'
          : s === '4' || s === 'iv' || s === 'four'
            ? '4'
            : s.includes('unstageable')
              ? '0'
              : '9';

  const stageLabel =
    stageDigit === '0' ? 'unstageable' : stageDigit === '9' ? 'unspecified stage' : `stage ${stageDigit}`;

  const siteLower = site.toLowerCase();
  if (/sacr|coccyx/.test(siteLower)) return { code: `L89.15${stageDigit}`, label: `Pressure ulcer of sacral region, ${stageLabel}` };
  if (/right\s+heel/.test(siteLower)) return { code: `L89.61${stageDigit}`, label: `Pressure ulcer of right heel, ${stageLabel}` };
  if (/left\s+heel/.test(siteLower)) return { code: `L89.62${stageDigit}`, label: `Pressure ulcer of left heel, ${stageLabel}` };
  if (/heel/.test(siteLower)) return { code: `L89.60${stageDigit}`, label: `Pressure ulcer of unspecified heel, ${stageLabel}` };
  if (/right\s+hip/.test(siteLower)) return { code: `L89.21${stageDigit}`, label: `Pressure ulcer of right hip, ${stageLabel}` };
  if (/left\s+hip/.test(siteLower)) return { code: `L89.22${stageDigit}`, label: `Pressure ulcer of left hip, ${stageLabel}` };
  if (/right\s+buttock/.test(siteLower)) return { code: `L89.31${stageDigit}`, label: `Pressure ulcer of right buttock, ${stageLabel}` };
  if (/left\s+buttock/.test(siteLower)) return { code: `L89.32${stageDigit}`, label: `Pressure ulcer of left buttock, ${stageLabel}` };
  if (/right\s+ankle/.test(siteLower)) return { code: `L89.51${stageDigit}`, label: `Pressure ulcer of right ankle, ${stageLabel}` };
  if (/left\s+ankle/.test(siteLower)) return { code: `L89.52${stageDigit}`, label: `Pressure ulcer of left ankle, ${stageLabel}` };
  if (/right\s+elbow/.test(siteLower)) return { code: `L89.01${stageDigit}`, label: `Pressure ulcer of right elbow, ${stageLabel}` };
  if (/left\s+elbow/.test(siteLower)) return { code: `L89.02${stageDigit}`, label: `Pressure ulcer of left elbow, ${stageLabel}` };
  return null;
}

const SINGLE_LINE_RULES: PatternRule[] = [
  // Type 2 Diabetes with specific manifestations
  {
    id: 't2dm-hyperglycemia',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+hyperglycemia\b|\bdiabetic\s+hyperglycemia\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.65' : 'E11.65'),
    concept: (_m, code) =>
      code === 'E10.65'
        ? 'Type 1 diabetes mellitus with hyperglycemia'
        : 'Type 2 diabetes mellitus with hyperglycemia',
    confidence: 97,
    rationale: (code) =>
      code === 'E10.65'
        ? 'Linked to active Type 1 diabetes with hyperglycemia.'
        : 'Explicitly documented Type 2 diabetes with hyperglycemia.',
  },
  {
    id: 't2dm-hypoglycemia',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+hypoglycemia\b/gi,
    code: 'E11.649',
    concept: 'Type 2 diabetes mellitus with hypoglycemia without coma',
    confidence: 95,
    rationale: 'Explicitly documented Type 2 diabetes with hypoglycemia (no coma mentioned).',
  },
  {
    id: 't2dm-autonomic-neuropathy',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?autonomic\s+(?:poly)?neuropathy\b|\bdiabetic\s+autonomic\s+(?:poly)?neuropathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.43' : 'E11.43'),
    concept: (_m, code) =>
      code === 'E10.43'
        ? 'Type 1 diabetes mellitus with diabetic autonomic (poly)neuropathy'
        : 'Type 2 diabetes mellitus with diabetic autonomic (poly)neuropathy',
    confidence: 96,
    rationale: (code) =>
      code === 'E10.43'
        ? 'Linked to documented Type 1 diabetes with autonomic neuropathy.'
        : 'Explicitly documented diabetic autonomic neuropathy.',
  },
  {
    id: 't2dm-polyneuropathy',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?polyneuropathy\b|\bdiabetic\s+polyneuropathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.42' : 'E11.42'),
    concept: (_m, code) =>
      code === 'E10.42'
        ? 'Type 1 diabetes mellitus with diabetic polyneuropathy'
        : 'Type 2 diabetes mellitus with diabetic polyneuropathy',
    confidence: 96,
    rationale: (code) =>
      code === 'E10.42'
        ? 'Linked to documented Type 1 diabetes.'
        : 'ICD-10-CM defaults unspecified diabetic polyneuropathy with T2DM to Type 2 (E11.42).',
  },
  {
    id: 't2dm-neuropathy',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?!autonomic\b)(?:diabetic\s+)?(?!autonomic\b)(?:peripheral\s+)?neuropathy\b|\bdiabetic\s+(?!autonomic\b)(?:peripheral\s+)?neuropathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.42' : 'E11.42'),
    concept: (_m, code) =>
      code === 'E10.42'
        ? 'Type 1 diabetes mellitus with diabetic polyneuropathy'
        : 'Type 2 diabetes mellitus with diabetic polyneuropathy',
    confidence: 93,
    rationale: 'Mapped under ICD-10-CM presumed causal link for diabetes with neuropathy.',
  },
  {
    id: 't2dm-pad-gangrene',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?(?:peripheral\s+angiopathy|pad|pvd)\s+with\s+gangrene\b|\bdiabetic\s+(?:peripheral\s+angiopathy\s+with\s+gangrene|gangrene)\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.52' : 'E11.52'),
    concept: (_m, code) =>
      code === 'E10.52'
        ? 'Type 1 diabetes mellitus with diabetic peripheral angiopathy with gangrene'
        : 'Type 2 diabetes mellitus with diabetic peripheral angiopathy with gangrene',
    confidence: 97,
    rationale: 'Explicitly documented diabetic peripheral angiopathy with gangrene (supersedes E11.51/E10.51).',
  },
  {
    id: 't2dm-pad',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?(?:peripheral\s+angiopathy|pad|pvd)\b|\bdiabetic\s+peripheral\s+angiopathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.51' : 'E11.51'),
    concept: (_m, code) =>
      code === 'E10.51'
        ? 'Type 1 diabetes mellitus with diabetic peripheral angiopathy without gangrene'
        : 'Type 2 diabetes mellitus with diabetic peripheral angiopathy without gangrene',
    confidence: 95,
    rationale: 'Mapped under ICD-10-CM diabetes with peripheral angiopathy without gangrene rule.',
  },
  {
    id: 't2dm-foot-ulcer',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?foot\s+ulcer\b|\bdiabetic\s+foot\s+ulcer\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.621' : 'E11.621'),
    concept: (_m, code) =>
      code === 'E10.621'
        ? 'Type 1 diabetes mellitus with foot ulcer'
        : 'Type 2 diabetes mellitus with foot ulcer',
    confidence: 95,
    rationale: 'Explicit diabetic foot ulcer; pair with specific L97.x site/severity code.',
    queryHint: 'Please document exact ulcer laterality, anatomical location (e.g., plantar midfoot), and depth/severity (fat layer, muscle, or bone) so the secondary L97.x code can be added.',
  },
  {
    id: 't2dm-retinopathy',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?retinopathy\b|\bdiabetic\s+retinopathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.319' : 'E11.319'),
    concept: (_m, code) =>
      code === 'E10.319'
        ? 'Type 1 diabetes mellitus with unspecified diabetic retinopathy without macular edema'
        : 'Type 2 diabetes mellitus with unspecified diabetic retinopathy without macular edema',
    confidence: 91,
    rationale: 'Documented diabetic retinopathy; query for severity and macular edema status.',
    queryHint: 'Please specify whether diabetic retinopathy is nonproliferative (mild/moderate/severe) or proliferative, laterality, and presence of macular edema.',
  },
  {
    id: 't2dm-nephropathy',
    pattern: /\b(?:type\s*2|t2dm|type\s*ii|dm2)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+(?:diabetic\s+)?nephropathy\b|\bdiabetic\s+nephropathy\b/gi,
    code: (_m, _full, ctx) => (ctx.hasT1dm && !ctx.hasT2dm ? 'E10.21' : 'E11.21'),
    concept: (_m, code) =>
      code === 'E10.21'
        ? 'Type 1 diabetes mellitus with diabetic nephropathy'
        : 'Type 2 diabetes mellitus with diabetic nephropathy',
    confidence: 95,
    rationale: 'Explicit diabetic nephropathy documented.',
  },
  {
    id: 't2dm-bare',
    pattern: /\b(?:type\s*2\s+diabetes(?:\s+mellitus)?|type\s*ii\s+diabetes(?:\s+mellitus)?|t2dm|dm2|non[- ]insulin[- ]dependent\s+diabetes)\b/gi,
    code: 'E11.9',
    concept: 'Type 2 diabetes mellitus without complications',
    method: 'guideline_default',
    confidence: 90,
    rationale: 'Guideline default for bare Type 2 diabetes when no complication is documented in the note.',
  },
  {
    id: 't1dm-hyperglycemia',
    pattern: /\b(?:type\s*1|t1dm|type\s*i|dm1)\s*(?:diabetes(?:\s+mellitus)?)?\s+with\s+hyperglycemia\b/gi,
    code: 'E10.65',
    concept: 'Type 1 diabetes mellitus with hyperglycemia',
    confidence: 97,
    rationale: 'Explicitly documented Type 1 diabetes with hyperglycemia.',
  },
  {
    id: 't1dm-bare',
    pattern: /\b(?:type\s*1\s+diabetes(?:\s+mellitus)?|type\s*i\s+diabetes(?:\s+mellitus)?|t1dm|dm1)\b/gi,
    code: 'E10.9',
    concept: 'Type 1 diabetes mellitus without complications',
    method: 'guideline_default',
    confidence: 90,
    rationale: 'Guideline default for bare Type 1 diabetes when no complication is specified.',
  },

  // Heart Failure (specific before general)
  {
    id: 'hf-aoc-systolic',
    pattern: /\bacute[- ]on[- ]chronic\s+systolic\s+(?:congestive\s+)?heart\s+failure\b|\bacute[- ]on[- ]chronic\s+hfref\b/gi,
    code: 'I50.23',
    concept: 'Acute on chronic systolic (congestive) heart failure',
    confidence: 97,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-acute-systolic',
    pattern: /\bacute\s+systolic\s+(?:congestive\s+)?heart\s+failure\b/gi,
    code: 'I50.21',
    concept: 'Acute systolic (congestive) heart failure',
    confidence: 96,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-chronic-systolic',
    pattern: /\bchronic\s+systolic\s+(?:congestive\s+)?heart\s+failure\b|\bchronic\s+hfref\b/gi,
    code: 'I50.22',
    concept: 'Chronic systolic (congestive) heart failure',
    confidence: 97,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-aoc-diastolic',
    pattern: /\bacute[- ]on[- ]chronic\s+diastolic\s+(?:congestive\s+)?heart\s+failure\b|\bacute[- ]on[- ]chronic\s+hfpef\b/gi,
    code: 'I50.33',
    concept: 'Acute on chronic diastolic (congestive) heart failure',
    confidence: 97,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-acute-diastolic',
    pattern: /\bacute\s+diastolic\s+(?:congestive\s+)?heart\s+failure\b/gi,
    code: 'I50.31',
    concept: 'Acute diastolic (congestive) heart failure',
    confidence: 96,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-chronic-diastolic',
    pattern: /\bchronic\s+diastolic\s+(?:congestive\s+)?heart\s+failure\b|\bchronic\s+hfpef\b/gi,
    code: 'I50.32',
    concept: 'Chronic diastolic (congestive) heart failure',
    confidence: 97,
    rationale: 'Exact acuity and ventricular type documented.',
  },
  {
    id: 'hf-combined-chronic',
    pattern: /\bchronic\s+combined\s+systolic\s+and\s+diastolic\s+heart\s+failure\b/gi,
    code: 'I50.42',
    concept: 'Chronic combined systolic and diastolic heart failure',
    confidence: 97,
    rationale: 'Explicit combined chronic systolic and diastolic heart failure.',
  },
  {
    id: 'hf-unspecified',
    pattern: /\b(?:congestive\s+heart\s+failure|heart\s+failure|chf)\b/gi,
    code: 'I50.9',
    concept: 'Heart failure, unspecified',
    method: 'guideline_default',
    confidence: 82,
    rationale: 'Unspecified heart failure; specificity query recommended.',
    queryHint: 'Please clarify heart failure type (systolic, diastolic, or combined) and acuity (acute, chronic, or acute on chronic).',
  },

  // Hypertension (guard against pulmonary/portal/ocular/intracranial/gestational/secondary/white-coat)
  {
    id: 'htn-bare',
    pattern: /\b(?:essential\s+(?:primary\s+)?hypertension|primary\s+hypertension|hypertension|htn|high\s+blood\s+pressure)\b/gi,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 32), m.index).toLowerCase();
      if (/\b(?:pulmonary|portal|ocular|intracranial|idiopathic\s+intracranial|gestational|pregnancy[- ]induced|maternal|renovascular|secondary|white\s+coat|orthostatic|pulm|borderline|transient|labile|situational|elevated|risk\s+of|screen(?:ing)?\s+for)\s+$/.test(before)) {
        return null;
      }
      return 'I10';
    },
    concept: 'Essential (primary) hypertension',
    method: 'guideline_default',
    confidence: 94,
    rationale: 'Guideline default for essential hypertension when no HF/CKD combination applies.',
  },

  // Respiratory
  {
    id: 'copd-exac',
    pattern: /\b(?:copd|chronic\s+obstructive\s+pulmonary\s+disease)\s+with\s+(?:acute\s+)?exacerbation\b|\bacute\s+exacerbation\s+of\s+copd\b/gi,
    code: 'J44.1',
    concept: 'Chronic obstructive pulmonary disease with (acute) exacerbation',
    confidence: 97,
    rationale: 'Explicitly documented COPD with acute exacerbation.',
  },
  {
    id: 'copd-lri',
    pattern: /\b(?:copd|chronic\s+obstructive\s+pulmonary\s+disease)\s+with\s+(?:acute\s+)?lower\s+respiratory\s+infection\b/gi,
    code: 'J44.0',
    concept: 'Chronic obstructive pulmonary disease with acute lower respiratory infection',
    confidence: 96,
    rationale: 'Explicitly documented COPD with acute lower respiratory infection.',
  },
  {
    id: 'copd-bare',
    pattern: /\b(?:copd|chronic\s+obstructive\s+pulmonary\s+disease)\b/gi,
    code: 'J44.9',
    concept: 'Chronic obstructive pulmonary disease, unspecified',
    method: 'guideline_default',
    confidence: 92,
    rationale: 'Documented COPD without documented exacerbation or lower respiratory infection.',
  },
  {
    id: 'asthma-mild-intermittent',
    pattern: /\bmild\s+intermittent\s+asthma\b/gi,
    code: 'J45.20',
    concept: 'Mild intermittent asthma, uncomplicated',
    confidence: 95,
    rationale: 'Documented mild intermittent asthma without acute exacerbation or status asthmaticus.',
  },
  {
    id: 'asthma-mild-persistent',
    pattern: /\bmild\s+persistent\s+asthma\b/gi,
    code: 'J45.30',
    concept: 'Mild persistent asthma, uncomplicated',
    confidence: 95,
    rationale: 'Documented mild persistent asthma without acute exacerbation or status asthmaticus.',
  },
  {
    id: 'asthma-moderate-persistent',
    pattern: /\bmoderate\s+persistent\s+asthma\b/gi,
    code: 'J45.40',
    concept: 'Moderate persistent asthma, uncomplicated',
    confidence: 95,
    rationale: 'Documented moderate persistent asthma without acute exacerbation or status asthmaticus.',
  },
  {
    id: 'asthma-unspec',
    pattern: /\basthma\b/gi,
    code: 'J45.909',
    concept: 'Unspecified asthma, uncomplicated',
    method: 'guideline_default',
    confidence: 86,
    rationale: 'Documented asthma without severity or persistence subtype.',
    queryHint: 'Please specify asthma severity (mild intermittent, mild persistent, moderate persistent, or severe persistent) and whether complicated by acute exacerbation.',
  },
  {
    id: 'resp-fail-chronic-hypoxia',
    pattern: /\bchronic\s+respiratory\s+failure\s+with\s+hypoxia\b/gi,
    code: 'J96.11',
    concept: 'Chronic respiratory failure with hypoxia',
    confidence: 96,
    rationale: 'Explicit chronic respiratory failure with hypoxia.',
  },
  {
    id: 'resp-fail-acute-hypoxia',
    pattern: /\bacute\s+respiratory\s+failure\s+with\s+hypoxia\b/gi,
    code: 'J96.01',
    concept: 'Acute respiratory failure with hypoxia',
    confidence: 96,
    rationale: 'Explicit acute respiratory failure with hypoxia.',
  },
  {
    id: 'pneumonia-unspec',
    pattern: /\b(?:community[- ]acquired\s+pneumonia|pneumonia)\b/gi,
    code: 'J18.9',
    concept: 'Pneumonia, unspecified organism',
    method: 'guideline_default',
    confidence: 88,
    rationale: 'Documented pneumonia without specified causative organism.',
    queryHint: 'Please document the suspected or confirmed causative organism if known from microbiology.',
  },

  // Atrial Fibrillation & Cardiac
  {
    id: 'afib-paroxysmal',
    pattern: /\bparoxysmal\s+(?:atrial\s+fibrillation|afib|a-fib)\b/gi,
    code: 'I48.0',
    concept: 'Paroxysmal atrial fibrillation',
    confidence: 96,
    rationale: 'Exact atrial fibrillation subtype documented.',
  },
  {
    id: 'afib-persistent',
    pattern: /\bpersistent\s+(?:atrial\s+fibrillation|afib|a-fib)\b/gi,
    code: 'I48.19',
    concept: 'Other persistent atrial fibrillation',
    confidence: 94,
    rationale: 'Persistent atrial fibrillation documented.',
  },
  {
    id: 'afib-chronic',
    pattern: /\bchronic\s+(?:atrial\s+fibrillation|afib|a-fib)\b/gi,
    code: 'I48.20',
    concept: 'Chronic atrial fibrillation, unspecified',
    confidence: 93,
    rationale: 'Chronic atrial fibrillation documented.',
  },
  {
    id: 'afib-bare',
    pattern: /\b(?:atrial\s+fibrillation|afib|a-fib)\b/gi,
    code: 'I48.91',
    concept: 'Unspecified atrial fibrillation',
    method: 'guideline_default',
    confidence: 90,
    rationale: 'Atrial fibrillation without subtype (paroxysmal/persistent/permanent).',
    queryHint: 'Please clarify atrial fibrillation subtype (paroxysmal, persistent, long-standing persistent, or permanent).',
  },
  {
    id: 'cad-no-angina',
    pattern: /\b(?:coronary\s+artery\s+disease|cad)(?:\s+without\s+angina)?\b/gi,
    code: 'I25.10',
    concept: 'Atherosclerotic heart disease of native coronary artery without angina pectoris',
    method: 'guideline_default',
    confidence: 91,
    rationale: 'Guideline default for native CAD without documented angina.',
  },

  // Common Home-Health Comorbidities
  {
    id: 'hyperlipidemia',
    pattern: /\b(?:hyperlipidemia|dyslipidemia)\b/gi,
    code: 'E78.5',
    concept: 'Hyperlipidemia, unspecified',
    confidence: 93,
    rationale: 'Documented hyperlipidemia.',
  },
  {
    id: 'hypothyroidism',
    pattern: /\bhypothyroidism\b/gi,
    code: 'E03.9',
    concept: 'Hypothyroidism, unspecified',
    confidence: 94,
    rationale: 'Documented hypothyroidism.',
  },
  {
    id: 'gerd',
    pattern: /\b(?:gerd|gastroesophageal\s+reflux(?:\s+disease)?)\b/gi,
    code: 'K21.9',
    concept: 'Gastro-esophageal reflux disease without esophagitis',
    confidence: 93,
    rationale: 'Documented GERD without mention of esophagitis.',
  },
  {
    id: 'uti',
    pattern: /\b(?:urinary\s+tract\s+infection|uti)\b/gi,
    code: 'N39.0',
    concept: 'Urinary tract infection, site not specified',
    confidence: 90,
    rationale: 'Documented urinary tract infection.',
    queryHint: 'Please document causative organism (e.g., E. coli) if culture results are available so B96.x can be paired.',
  },
  {
    id: 'aki',
    pattern: /\b(?:acute\s+kidney\s+injury|acute\s+renal\s+failure|aki)\b/gi,
    code: 'N17.9',
    concept: 'Acute kidney failure, unspecified',
    confidence: 92,
    rationale: 'Documented acute kidney injury.',
  },
  {
    id: 'sepsis',
    pattern: /\bsepsis\b/gi,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 24), m.index).toLowerCase();
      const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 24)).toLowerCase();
      // Reject non-diagnostic sepsis workflows, severe sepsis (requires R65.2x pairing), and ambiguous urosepsis
      if (/\b(?:severe|uro|post[- ]?procedural|neonatal|puerperal|screen(?:ing)?|eval(?:uation)?|risk\s+of)\s*$/i.test(before)) {
        return null;
      }
      if (/^\s*(?:protocol|bundle|screen(?:ing)?|workup|alert|order\s*set|criteria|checklist)\b/i.test(after)) {
        return null;
      }
      return 'A41.9';
    },
    concept: 'Sepsis, unspecified organism',
    confidence: 90,
    rationale: 'Documented sepsis; query for organism and associated acute organ dysfunction.',
    queryHint: 'Please specify the infectious source, organism, and any sepsis-related organ dysfunction (severe sepsis/shock).',
  },
  {
    id: 'depression',
    pattern: /\b(?:major\s+depressive\s+disorder|depression)\b/gi,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 28), m.index).toLowerCase();
      if (/\b(?:respiratory|st[- ]?segment|st|cns|central\s+nervous\s+system|cardiac|myocardial|bone\s+marrow|mood\s+free\s+of|skin|skull|postpartum|seasonal|bipolar|situational)\s+$/.test(before)) {
        return null;
      }
      return 'F32.A';
    },
    concept: 'Depression, unspecified',
    confidence: 88,
    rationale: 'Documented depression without episode/severity specification.',
  },
  {
    id: 'cellulitis-leg',
    pattern: /\b(?:(left|right)\s+(?:lower\s+extremity|leg)\s+cellulitis|cellulitis\s+of\s+(?:the\s+)?(left|right)\s+(?:lower\s+extremity|leg|lower\s+limb))\b/gi,
    code: (m) => {
      const side = (m[1] || m[2] || '').toLowerCase();
      return side === 'right' ? 'L03.115' : 'L03.116';
    },
    concept: (_m, code) =>
      code === 'L03.115' ? 'Cellulitis of right lower limb' : 'Cellulitis of left lower limb',
    confidence: 96,
    rationale: 'Exact site and laterality documented for cellulitis.',
  },
  {
    id: 'ckd-other-stages',
    pattern: /\b(?:chronic\s+kidney\s+disease|ckd)\s*(?:,?\s*stage\s*([1245])|\s+5)\b|\b(?:end[- ]stage\s+renal\s+disease|esrd)\b/gi,
    code: (m) => {
      if (/end[- ]stage|esrd/i.test(m[0])) return 'N18.6';
      const st = m[1];
      if (st === '1') return 'N18.1';
      if (st === '2') return 'N18.2';
      if (st === '4') return 'N18.4';
      if (st === '5') return 'N18.5';
      return null;
    },
    concept: (_m, code) => {
      const labels: Record<string, string> = {
        'N18.1': 'Chronic kidney disease, stage 1',
        'N18.2': 'Chronic kidney disease, stage 2 (mild)',
        'N18.4': 'Chronic kidney disease, stage 4 (severe)',
        'N18.5': 'Chronic kidney disease, stage 5',
        'N18.6': 'End stage renal disease',
      };
      return labels[code] ?? 'Chronic kidney disease';
    },
    confidence: 97,
    rationale: 'Explicit CKD stage documented.',
  },
  {
    id: 'knee-aftercare',
    pattern: /\baftercare\s+(?:following|for)\s+(?:the\s+)?(?:right|left)?\s*knee\s+(?:replacement|arthroplasty)\b|\bs\/p\s+(?:right|left)\s+tka\b/gi,
    code: (m) => {
      if (/^s\/p/i.test(m[0])) {
        const input = m.input ?? '';
        const before = input.slice(Math.max(0, m.index - 32), m.index).toLowerCase();
        const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 28)).toLowerCase();
        if (/\b(?:remote|prior|previous|years?\s+ago|old|20(?:0\d|1\d|2[0-4]))\b/.test(`${before} ${after}`)) {
          return null;
        }
      }
      return 'Z47.1';
    },
    concept: 'Aftercare following joint replacement surgery',
    confidence: 95,
    rationale: 'Official home-health aftercare code following joint replacement (pair with Z96.65x).',
  },
  {
    id: 'hip-aftercare',
    pattern: /\baftercare\s+(?:following|for)\s+(?:the\s+)?(?:right|left)?\s*hip\s+(?:replacement|arthroplasty)\b|\bs\/p\s+(?:right|left)\s+tha\b/gi,
    code: (m) => {
      if (/^s\/p/i.test(m[0])) {
        const input = m.input ?? '';
        const before = input.slice(Math.max(0, m.index - 32), m.index).toLowerCase();
        const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 28)).toLowerCase();
        if (/\b(?:remote|prior|previous|years?\s+ago|old|20(?:0\d|1\d|2[0-4]))\b/.test(`${before} ${after}`)) {
          return null;
        }
      }
      return 'Z47.1';
    },
    concept: 'Aftercare following joint replacement surgery',
    confidence: 95,
    rationale: 'Official home-health aftercare code following joint replacement (pair with Z96.64x).',
  },
  {
    id: 'joint-presence-knee',
    pattern: /\b(right|left)\s+(?:(?:total\s+)?knee\s+(?:replacement|arthroplasty)|(?:total\s+)?tka)\b/gi,
    allowHistorical: true,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 36), m.index).toLowerCase();
      const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 28)).toLowerCase();
      if (/\b(?:scheduled\s+for|pending|planned|upcoming|considering|candidate\s+for|needs?|recommended|referred\s+for|deferred|cancelled)\s+(?:a\s+|an\s+|the\s+)?$/.test(before)) {
        return null;
      }
      if (/\b(?:removed|explanted|removal|explantation)\b/.test(after)) {
        return null;
      }
      return m[1].toLowerCase() === 'right' ? 'Z96.651' : 'Z96.652';
    },
    concept: (_m, code) =>
      code === 'Z96.651' ? 'Presence of right artificial knee joint' : 'Presence of left artificial knee joint',
    confidence: 94,
    rationale: 'Presence of orthopedic joint implant with documented laterality.',
  },
  {
    id: 'joint-presence-hip',
    pattern: /\b(right|left)\s+(?:(?:total\s+)?hip\s+(?:replacement|arthroplasty)|(?:total\s+)?tha)\b/gi,
    allowHistorical: true,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 36), m.index).toLowerCase();
      const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 28)).toLowerCase();
      if (/\b(?:scheduled\s+for|pending|planned|upcoming|considering|candidate\s+for|needs?|recommended|referred\s+for|deferred|cancelled)\s+(?:a\s+|an\s+|the\s+)?$/.test(before)) {
        return null;
      }
      if (/\b(?:removed|explanted|removal|explantation)\b/.test(after)) {
        return null;
      }
      return m[1].toLowerCase() === 'right' ? 'Z96.641' : 'Z96.642';
    },
    concept: (_m, code) =>
      code === 'Z96.641' ? 'Presence of right artificial hip joint' : 'Presence of left artificial hip joint',
    confidence: 94,
    rationale: 'Presence of orthopedic joint implant with documented laterality.',
  },

  // Urology, Vascular, Hematology & Stroke Sequelae
  {
    id: 'bph-with-luts',
    pattern: /\b(?:benign\s+prostatic\s+hyperplasia|bph)\s+(?:with|w\/)\s+(?:lower\s+urinary\s+tract\s+symptoms|luts)\b/gi,
    code: 'N40.1',
    concept: 'Benign prostatic hyperplasia with lower urinary tract symptoms',
    confidence: 96,
    rationale: 'Explicitly documented BPH with lower urinary tract symptoms (pair specific symptom code such as R35.x/R33.x if documented).',
  },
  {
    id: 'bph-bare',
    pattern: /\b(?:benign\s+prostatic\s+hyperplasia|bph)\b/gi,
    code: 'N40.0',
    concept: 'Benign prostatic hyperplasia without lower urinary tract symptoms',
    method: 'guideline_default',
    confidence: 89,
    rationale: 'Documented BPH without lower urinary tract symptoms mentioned.',
    queryHint: 'Please clarify whether benign prostatic hyperplasia is accompanied by lower urinary tract symptoms (LUTS) such as nocturia, hesitancy, or incomplete emptying.',
  },
  {
    id: 'venous-insufficiency',
    pattern: /\b(?:chronic\s+)?(?:peripheral\s+)?venous\s+insufficiency\b/gi,
    code: 'I87.2',
    concept: 'Venous insufficiency (chronic) (peripheral)',
    confidence: 94,
    rationale: 'Documented chronic peripheral venous insufficiency.',
  },
  {
    id: 'lymphedema',
    pattern: /\blymphedema\b/gi,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 28), m.index).toLowerCase();
      // Postmastectomy lymphedema belongs to I97.2, NOT I89.0
      if (/\b(?:post[- ]?mastectomy|hereditary|congenital)\s+$/.test(before)) {
        return null;
      }
      return 'I89.0';
    },
    concept: 'Lymphedema, not elsewhere classified',
    confidence: 93,
    rationale: 'Documented lymphedema (postmastectomy I97.2 and hereditary forms excluded from I89.0).',
  },
  {
    id: 'hemiplegia-post-stroke-a',
    pattern: /\b(?:hemiplegia|hemiparesis)\s+(?:and\s+(?:hemiparesis|hemiplegia)\s+)?(?:following|due\s+to|secondary\s+to|after|post)\s+(?:a\s+)?(?:cerebral\s+infarction|ischemic\s+stroke|cva|stroke)\s+(?:affecting|of|involving)\s+(?:the\s+)?(right|left)\s+(non[- ]?dominant|dominant)(?:\s+side)?\b/gi,
    code: (m) => {
      const side = m[1].toLowerCase();
      const nonDom = /non/.test(m[2].toLowerCase());
      if (side === 'right') return nonDom ? 'I69.353' : 'I69.351';
      return nonDom ? 'I69.354' : 'I69.352';
    },
    concept: (_m, code) => {
      const map: Record<string, string> = {
        'I69.351': 'Hemiplegia and hemiparesis following cerebral infarction affecting right dominant side',
        'I69.352': 'Hemiplegia and hemiparesis following cerebral infarction affecting left dominant side',
        'I69.353': 'Hemiplegia and hemiparesis following cerebral infarction affecting right non-dominant side',
        'I69.354': 'Hemiplegia and hemiparesis following cerebral infarction affecting left non-dominant side',
      };
      return map[code] ?? 'Hemiplegia following cerebral infarction';
    },
    confidence: 97,
    rationale: 'Explicit stroke sequela hemiplegia/hemiparesis with documented laterality and dominance.',
  },
  {
    id: 'hemiplegia-post-stroke-b',
    pattern: /\b(right|left)\s+(non[- ]?dominant|dominant)\s+(?:side\s+)?(?:hemiplegia|hemiparesis)\s+(?:following|due\s+to|secondary\s+to|from|after|post)\s+(?:a\s+)?(?:cerebral\s+infarction|ischemic\s+stroke|cva|stroke)\b/gi,
    code: (m) => {
      const side = m[1].toLowerCase();
      const nonDom = /non/.test(m[2].toLowerCase());
      if (side === 'right') return nonDom ? 'I69.353' : 'I69.351';
      return nonDom ? 'I69.354' : 'I69.352';
    },
    concept: (_m, code) => {
      const map: Record<string, string> = {
        'I69.351': 'Hemiplegia and hemiparesis following cerebral infarction affecting right dominant side',
        'I69.352': 'Hemiplegia and hemiparesis following cerebral infarction affecting left dominant side',
        'I69.353': 'Hemiplegia and hemiparesis following cerebral infarction affecting right non-dominant side',
        'I69.354': 'Hemiplegia and hemiparesis following cerebral infarction affecting left non-dominant side',
      };
      return map[code] ?? 'Hemiplegia following cerebral infarction';
    },
    confidence: 97,
    rationale: 'Explicit stroke sequela hemiplegia/hemiparesis with documented laterality and dominance.',
  },
  {
    id: 'anemia-ckd-explicit',
    pattern: /\banemia\s+(?:in|due\s+to|secondary\s+to|associated\s+with)\s+(?:ckd|chronic\s+kidney\s+disease)\b/gi,
    code: 'D63.1',
    concept: 'Anemia in chronic kidney disease',
    method: 'combination_rule',
    confidence: 96,
    rationale: 'Explicitly documented anemia in chronic kidney disease (sequence N18.x prior to D63.1 when applicable).',
  },
  {
    id: 'anemia-unspec',
    pattern: /\banemia\b/gi,
    code: (m) => {
      const input = m.input ?? '';
      const before = input.slice(Math.max(0, m.index - 36), m.index).toLowerCase();
      const after = input.slice(m.index + m[0].length, Math.min(input.length, m.index + m[0].length + 32)).toLowerCase();
      if (/(?:iron[- ]deficiency|pernicious|vitamin\s+b[- ]?12|b12|folate|sickle\s+cell|aplastic|hemolytic|acute\s+blood\s+loss|chronic\s+blood\s+loss|posthemorrhagic|macrocytic|megaloblastic|microcytic|normocytic|thalassemia|sideroblastic|autoimmune|renal|maternal)\s+$/.test(before)) {
        return null;
      }
      if (/^\s+of\s+(?:chronic\s+disease|pregnancy|prematurity|neoplastic|malignancy|iron)/.test(after)) {
        return null;
      }
      return 'D64.9';
    },
    concept: 'Anemia, unspecified',
    method: 'guideline_default',
    confidence: 88,
    rationale: 'Documented anemia without specified etiology (automatically upgraded to D63.1 when paired with active CKD).',
    queryHint: 'Please document the specific etiology of anemia (e.g., iron deficiency, chronic kidney disease, or blood loss) if clinically known.',
  },
  {
    id: 'chronic-pain',
    pattern: /\bchronic\s+pain\b/gi,
    code: 'G89.29',
    concept: 'Other chronic pain',
    confidence: 92,
    rationale: 'Documented chronic pain (pair with site-specific pain code when applicable).',
  },
  {
    id: 'generalized-weakness',
    pattern: /\b(?:generalized|muscle|overall|bilateral\s+lower\s+extremity)\s+weakness\b/gi,
    code: 'R53.1',
    concept: 'Weakness',
    confidence: 89,
    rationale: 'Documented weakness symptom supporting home-health skilled therapy/nursing need.',
  },
  {
    id: 'unsteadiness-on-feet',
    pattern: /\b(?:unsteadiness\s+on\s+feet|unsteady\s+gait)\b/gi,
    code: 'R26.81',
    concept: 'Unsteadiness on feet',
    confidence: 92,
    rationale: 'Documented unsteadiness on feet / unsteady gait.',
  },
];

export function runClinicalRules(noteText: string): {
  findings: RuleFinding[];
  excluded: ExcludedFinding[];
} {
  const lines = parseDocumentLines(noteText);
  const findings: RuleFinding[] = [];
  const excluded: ExcludedFinding[] = [];
  const seenCodes = new Set<string>();
  const addFinding = (f: RuleFinding) => {
    if (seenCodes.has(f.code)) return;
    seenCodes.add(f.code);
    findings.push(f);
  };

  // 0) Build non-codable section map once using shared extractor logic
  const nonActiveSectionByLine = buildNonActiveSectionMap(lines);

  // Pre-scan diabetes flags STRICTLY from active, non-negated, non-family, non-differential lines
  // so "No history of Type 2 diabetes" never misroutes an active Type 1 diabetic to E11.x.
  const t2Re = /\b(?:type\s*2\s+diabetes|type\s*ii\s+diabetes|t2dm|dm2|non[- ]insulin[- ]dependent\s+diabetes)\b/gi;
  const t1Re = /\b(?:type\s*1\s+diabetes|type\s*i\s+diabetes|t1dm|dm1)\b/gi;
  let hasT2dm = false;
  let hasT1dm = false;
  for (const line of lines) {
    if (nonActiveSectionByLine.has(line.index)) continue;
    t2Re.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = t2Re.exec(line.clean)) !== null) {
      if (isPrecededByStatus(line.clean, m.index, m.index + m[0].length).status === 'active') {
        hasT2dm = true;
      }
    }
    t1Re.lastIndex = 0;
    while ((m = t1Re.exec(line.clean)) !== null) {
      if (isPrecededByStatus(line.clean, m.index, m.index + m[0].length).status === 'active') {
        hasT1dm = true;
      }
    }
  }

  // 1) CKD Stage 3 across full text (supports PDF split-line "stage 3\nb" while rejecting prose "stage 3 a week ago")
  const ckd3Re = /\b(?:chronic\s+kidney\s+disease|ckd)\s*,?\s*stage\s*3(?:([ab])\b|\s*\r?\n\s*([ab])(?=[.,;:)]|\s*(?:\r?\n|$)))?/gi;
  let ckd3Match: RegExpExecArray | null;
  while ((ckd3Match = ckd3Re.exec(noteText)) !== null) {
    const startIdx = ckd3Match.index;
    const beforeAll = noteText.slice(0, startIdx);
    const lineNum = beforeAll.split(/\r?\n/).length;
    const lineStart = Math.max(0, noteText.lastIndexOf('\n', startIdx) + 1);
    const lineEndRaw = noteText.indexOf('\n', startIdx);
    const lineEnd = lineEndRaw === -1 ? noteText.length : lineEndRaw;
    const lineText = noteText.slice(lineStart, lineEnd);
    const relStart = startIdx - lineStart;
    const relEnd = Math.min(lineText.length, relStart + ckd3Match[0].split(/\r?\n/)[0].length);
    const sectionGuard = nonActiveSectionByLine.get(lineNum - 1);

    const pageHits = [...beforeAll.matchAll(/\[Page\s+(\d+)[^\]]*\]/gi)];
    const pageNum = pageHits.length > 0 ? pageHits[pageHits.length - 1][1] : null;
    const sourceLocation = pageNum ? `Page ${pageNum}, Line ${lineNum}` : `Line ${lineNum}`;
    const quote = lineText.replace(/\[Page\s+\d+[^\]]*\]/gi, '').trim();

    if (sectionGuard) {
      excluded.push({ phrase: ckd3Match[0].replace(/\s+/g, ' '), status: sectionGuard.status, reason: sectionGuard.reason, sourceLocation, verbatimQuote: quote });
      continue;
    }

    const { status, reason } = isPrecededByStatus(lineText, relStart, relEnd);

    if (status !== 'active') {
      excluded.push({ phrase: ckd3Match[0].replace(/\s+/g, ' '), status, reason: reason ?? status, sourceLocation, verbatimQuote: quote });
      continue;
    }

    const sub = (ckd3Match[1] || ckd3Match[2] || '').toLowerCase();
    const code = sub === 'a' ? 'N18.31' : sub === 'b' ? 'N18.32' : 'N18.30';
    const label =
      sub === 'a'
        ? 'Chronic kidney disease, stage 3a'
        : sub === 'b'
          ? 'Chronic kidney disease, stage 3b'
          : 'Chronic kidney disease, stage 3 unspecified';
    addFinding({
      code,
      concept: label,
      method: 'clinical_rule',
      confidence: sub ? 98 : 92,
      status: 'active',
      sourceLocation,
      verbatimQuote: sub ? `${quote}${ckd3Match[2] ? ` ${sub}` : ''}` : quote,
      rationale: sub
        ? `Explicitly documented CKD stage 3${sub}${ckd3Match[2] ? ' (rejoined across PDF line break)' : ''}.`
        : 'CKD stage 3 documented without a/b substage; prose words after "stage 3" are intentionally ignored.',
      queryHint: sub ? undefined : 'Please clarify CKD stage 3 substage (3a vs 3b) based on latest eGFR trend.',
    });
  }

  // 2) Pressure Ulcers (anatomical site × stage), ignoring trailing negations
  const pressureRe1 =
    /\bpressure\s+(?:ulcer|injury)\s+(?:of\s+)?(?:the\s+)?(sacral\s+region|sacrum|coccyx|right\s+heel|left\s+heel|heel|right\s+hip|left\s+hip|right\s+buttock|left\s+buttock|right\s+ankle|left\s+ankle|right\s+elbow|left\s+elbow)\s*,?\s*(?:stage\s*(1|2|3|4|i{1,3}|iv|one|two|three|four)|(unstageable))/gi;
  const pressureRe2 =
    /\b(?:stage\s*(1|2|3|4|i{1,3}|iv|one|two|three|four)|(unstageable))\s+(sacral|coccyx|right\s+heel|left\s+heel|heel|right\s+hip|left\s+hip|right\s+buttock|left\s+buttock|right\s+ankle|left\s+ankle|right\s+elbow|left\s+elbow)\s+pressure\s+(?:ulcer|injury)\b/gi;

  for (const line of lines) {
    const sectionGuard = nonActiveSectionByLine.get(line.index);
    for (const re of [pressureRe1, pressureRe2]) {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line.clean)) !== null) {
        if (sectionGuard) {
          excluded.push({
            phrase: m[0],
            status: sectionGuard.status,
            reason: sectionGuard.reason,
            sourceLocation: line.sourceLocation,
            verbatimQuote: line.clean,
          });
          continue;
        }
        const { status, reason } = isPrecededByStatus(line.clean, m.index, m.index + m[0].length);
        if (status !== 'active') {
          excluded.push({
            phrase: m[0],
            status,
            reason: reason ?? status,
            sourceLocation: line.sourceLocation,
            verbatimQuote: line.clean,
          });
          continue;
        }
        const site = re === pressureRe1 ? m[1] : m[3];
        const stageRaw = re === pressureRe1 ? (m[2] || m[3] || '') : (m[1] || m[2] || '');
        const resolved = resolvePressureUlcerCode(site, stageRaw);
        if (resolved) {
          addFinding({
            code: resolved.code,
            concept: resolved.label,
            method: 'clinical_rule',
            confidence: 97,
            status: 'active',
            sourceLocation: line.sourceLocation,
            verbatimQuote: line.clean,
            rationale: 'Anatomical site and pressure ulcer stage verified in active clause.',
            queryHint: resolved.code.endsWith('9')
              ? 'Please document pressure ulcer stage (1–4 or unstageable).'
              : undefined,
          });
        }
      }
    }
  }

  // 3) Single-line deterministic rules
  const preliminaryFlags: DocumentFlags = {
    hasT2dm,
    hasT1dm,
    hasHtn: false,
    hasHf: false,
    ckdCode: null,
    ckdIsSevere: false,
  };

  for (const line of lines) {
    const sectionGuard = nonActiveSectionByLine.get(line.index);
    for (const rule of SINGLE_LINE_RULES) {
      rule.pattern.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = rule.pattern.exec(line.clean)) !== null) {
        if (sectionGuard) {
          excluded.push({
            phrase: m[0],
            status: sectionGuard.status,
            reason: sectionGuard.reason,
            sourceLocation: line.sourceLocation,
            verbatimQuote: line.clean,
          });
          continue;
        }
        const { status, reason } = isPrecededByStatus(line.clean, m.index, m.index + m[0].length);
        const permitted = status === 'active' || (rule.allowHistorical === true && status === 'historical');
        if (!permitted) {
          excluded.push({
            phrase: m[0],
            status,
            reason: reason ?? status,
            sourceLocation: line.sourceLocation,
            verbatimQuote: line.clean,
          });
          continue;
        }
        const code = typeof rule.code === 'function' ? rule.code(m, noteText, preliminaryFlags) : rule.code;
        if (!code) continue;
        const concept = typeof rule.concept === 'function' ? rule.concept(m, code) : rule.concept;
        const rationale = typeof rule.rationale === 'function' ? rule.rationale(code) : rule.rationale;
        addFinding({
          code,
          concept,
          method: rule.method ?? 'clinical_rule',
          confidence: rule.confidence ?? 92,
          status: 'active',
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
          rationale,
          suppressesCodes: rule.suppresses,
          queryHint: rule.queryHint,
        });
      }
    }
  }

  // 4) Unspecified Osteoarthritis check (keeps note-level laterality)
  for (const line of lines) {
    const sectionGuard = nonActiveSectionByLine.get(line.index);
    const oaMatch = /\bosteoarthritis\s+of\s+(?:the\s+)?(?:(left|right|bilateral)\s+)?knee\b/i.exec(line.clean);
    if (oaMatch) {
      if (sectionGuard) {
        excluded.push({ phrase: oaMatch[0], status: sectionGuard.status, reason: sectionGuard.reason, sourceLocation: line.sourceLocation, verbatimQuote: line.clean });
        continue;
      }
      const { status, reason } = isPrecededByStatus(line.clean, oaMatch.index, oaMatch.index + oaMatch[0].length);
      if (status !== 'active') {
        excluded.push({ phrase: oaMatch[0], status, reason: reason ?? status, sourceLocation: line.sourceLocation, verbatimQuote: line.clean });
      } else {
        const side = oaMatch[1]?.toLowerCase() ?? detectLaterality(line.clean);
        const code = side === 'right' ? 'M17.11' : side === 'left' ? 'M17.12' : side === 'bilateral' ? 'M17.0' : 'M17.9';
        addFinding({
          code,
          concept:
            code === 'M17.11'
              ? 'Unilateral primary osteoarthritis, right knee'
              : code === 'M17.12'
                ? 'Unilateral primary osteoarthritis, left knee'
                : code === 'M17.0'
                  ? 'Bilateral primary osteoarthritis of knee'
                  : 'Osteoarthritis of knee, unspecified',
          method: 'clinical_rule',
          confidence: side ? 95 : 85,
          status: 'active',
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
          rationale: side ? 'Osteoarthritis with documented laterality.' : 'Laterality missing for knee osteoarthritis.',
          queryHint: side ? undefined : 'Please specify knee laterality (right, left, or bilateral).',
        });
      }
    }
  }

  // 4b) Personal history of DVT / venous thrombosis (explicitly codable as Z86.718, guarded against negated/family/uncertain history)
  const hxDvtRe = /\b(?:personal\s+)?(?:history\s+of|h\/o|hx\s*(?:of|:)|pmh\s*(?:of|:))\s+(?:a\s+|an\s+|prior\s+|previous\s+)?(?:dvt|deep\s+vein\s+thrombosis|deep\s+venous\s+thrombosis|venous\s+thrombosis)\b/gi;
  for (const line of lines) {
    const sectionGuard = nonActiveSectionByLine.get(line.index);
    hxDvtRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = hxDvtRe.exec(line.clean)) !== null) {
      if (sectionGuard) {
        excluded.push({
          phrase: m[0],
          status: sectionGuard.status,
          reason: sectionGuard.reason,
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
        });
        continue;
      }
      const before = line.clean.slice(Math.max(0, m.index - 45), m.index).toLowerCase();
      const after = line.clean.slice(m.index + m[0].length, Math.min(line.clean.length, m.index + m[0].length + 32)).toLowerCase();
      if (/\b(?:family|mother|father|sister|brother|maternal|paternal)\b/.test(before)) {
        excluded.push({
          phrase: m[0],
          status: 'family_history',
          reason: 'Family history of DVT (not personal history Z86.718)',
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
        });
        continue;
      }
      if (/\b(?:no|not|denies|denied|negative\s+for|without|rule\s*out|r\/o|unlikely|unknown)\b/.test(before) || /^\s*(?:ruled\s+out|negative|denied|unlikely)\b/.test(after)) {
        excluded.push({
          phrase: m[0],
          status: 'negated',
          reason: 'Negated or unconfirmed personal history of DVT',
          sourceLocation: line.sourceLocation,
          verbatimQuote: line.clean,
        });
        continue;
      }
      addFinding({
        code: 'Z86.718',
        concept: 'Personal history of other venous thrombosis and embolism',
        method: 'clinical_rule',
        confidence: 95,
        status: 'active',
        sourceLocation: line.sourceLocation,
        verbatimQuote: line.clean,
        rationale: 'Documented personal history of deep vein / venous thrombosis maps to Z86.718.',
      });
    }
  }

  // 5) Official ICD-10-CM "With" Combination Rules
  const ckdFinding = findings.find((f) => f.code.startsWith('N18.'));
  const hfFinding = findings.find((f) => f.code.startsWith('I50.'));
  const htnFinding = findings.find((f) => f.code === 'I10');
  const activeT2dm = findings.some((f) => f.code.startsWith('E11.'));
  const activeT1dm = findings.some((f) => f.code.startsWith('E10.'));
  const ckdIsSevere = Boolean(ckdFinding && (ckdFinding.code === 'N18.5' || ckdFinding.code === 'N18.6'));

  // T2DM + CKD -> presumed causal link E11.22 (paired alongside N18.x)
  if (activeT2dm && ckdFinding && !seenCodes.has('E11.22')) {
    addFinding({
      code: 'E11.22',
      concept: 'Type 2 diabetes mellitus with diabetic chronic kidney disease',
      method: 'combination_rule',
      confidence: 96,
      status: 'active',
      sourceLocation: ckdFinding.sourceLocation,
      verbatimQuote: ckdFinding.verbatimQuote,
      rationale: 'ICD-10-CM presumes causal relationship ("with" guideline) between Type 2 diabetes and CKD; code E11.22 alongside N18.x.',
    });
  }
  if (activeT1dm && ckdFinding && !seenCodes.has('E10.22')) {
    addFinding({
      code: 'E10.22',
      concept: 'Type 1 diabetes mellitus with diabetic chronic kidney disease',
      method: 'combination_rule',
      confidence: 96,
      status: 'active',
      sourceLocation: ckdFinding.sourceLocation,
      verbatimQuote: ckdFinding.verbatimQuote,
      rationale: 'ICD-10-CM presumes causal relationship ("with" guideline) between Type 1 diabetes and CKD; code E10.22 alongside N18.x.',
    });
  }

  // HTN + HF + CKD -> I13.0 / I13.2; HTN + CKD -> I12.9 / I12.0; HTN + HF -> I11.0
  const suppressed = new Set<string>();
  if (htnFinding && hfFinding && ckdFinding) {
    const comboCode = ckdIsSevere ? 'I13.2' : 'I13.0';
    addFinding({
      code: comboCode,
      concept: ckdIsSevere
        ? 'Hypertensive heart and chronic kidney disease with heart failure and with stage 5 chronic kidney disease, or end stage renal disease'
        : 'Hypertensive heart and chronic kidney disease with heart failure and stage 1 through stage 4 chronic kidney disease, or unspecified chronic kidney disease',
      method: 'combination_rule',
      confidence: 97,
      status: 'active',
      sourceLocation: htnFinding.sourceLocation,
      verbatimQuote: `${htnFinding.verbatimQuote} · ${hfFinding.verbatimQuote} · ${ckdFinding.verbatimQuote}`,
      rationale: `ICD-10-CM presumed causal link combines hypertension, heart failure, and CKD into ${comboCode} (replaces I10; retain I50.x and N18.x).`,
    });
    suppressed.add('I10');
  } else if (htnFinding && ckdFinding) {
    const comboCode = ckdIsSevere ? 'I12.0' : 'I12.9';
    addFinding({
      code: comboCode,
      concept: ckdIsSevere
        ? 'Hypertensive chronic kidney disease with stage 5 chronic kidney disease or end stage renal disease'
        : 'Hypertensive chronic kidney disease with stage 1 through stage 4 chronic kidney disease, or unspecified chronic kidney disease',
      method: 'combination_rule',
      confidence: 97,
      status: 'active',
      sourceLocation: htnFinding.sourceLocation,
      verbatimQuote: `${htnFinding.verbatimQuote} · ${ckdFinding.verbatimQuote}`,
      rationale: `ICD-10-CM presumed causal link combines hypertension and CKD into ${comboCode} (replaces I10; retain N18.x).`,
    });
    suppressed.add('I10');
  } else if (htnFinding && hfFinding) {
    addFinding({
      code: 'I11.0',
      concept: 'Hypertensive heart disease with heart failure',
      method: 'combination_rule',
      confidence: 96,
      status: 'active',
      sourceLocation: htnFinding.sourceLocation,
      verbatimQuote: `${htnFinding.verbatimQuote} · ${hfFinding.verbatimQuote}`,
      rationale: 'ICD-10-CM presumed causal link combines hypertension and heart failure into I11.0 (replaces I10; retain I50.x).',
    });
    suppressed.add('I10');
  }

  // Anemia + CKD -> D63.1 (replaces unspecified D64.9; retain N18.x)
  const anemiaFinding = findings.find((f) => f.code === 'D64.9');
  if (anemiaFinding && ckdFinding && !seenCodes.has('D63.1')) {
    addFinding({
      code: 'D63.1',
      concept: 'Anemia in chronic kidney disease',
      method: 'combination_rule',
      confidence: 96,
      status: 'active',
      sourceLocation: anemiaFinding.sourceLocation,
      verbatimQuote: `${anemiaFinding.verbatimQuote} · ${ckdFinding.verbatimQuote}`,
      rationale: 'ICD-10-CM Alphabetic Index links unspecified anemia with CKD to D63.1 (replaces D64.9; sequence N18.x prior to D63.1).',
    });
  }

  // Suppress less-specific duplicates and superseded diabetic/vascular codes
  if (findings.some((f) => f.code === 'D63.1')) suppressed.add('D64.9');
  if (findings.some((f) => f.code.startsWith('E11.') && f.code !== 'E11.9')) suppressed.add('E11.9');
  if (findings.some((f) => f.code === 'E11.22')) suppressed.add('E11.21');
  if (findings.some((f) => f.code === 'E11.52')) suppressed.add('E11.51');
  if (findings.some((f) => f.code.startsWith('E10.') && f.code !== 'E10.9')) suppressed.add('E10.9');
  if (findings.some((f) => f.code === 'E10.22')) suppressed.add('E10.21');
  if (findings.some((f) => f.code === 'E10.52')) suppressed.add('E10.51');
  if (findings.some((f) => f.code.startsWith('I50.') && f.code !== 'I50.9')) suppressed.add('I50.9');
  if (findings.some((f) => f.code === 'J44.1' || f.code === 'J44.0')) suppressed.add('J44.9');
  if (findings.some((f) => f.code.startsWith('J45.') && f.code !== 'J45.909')) suppressed.add('J45.909');
  if (findings.some((f) => f.code.startsWith('I48.') && f.code !== 'I48.91')) suppressed.add('I48.91');
  if (findings.some((f) => f.code === 'N40.1')) suppressed.add('N40.0');

  return {
    findings: findings.filter((f) => !suppressed.has(f.code)),
    excluded,
  };
}
