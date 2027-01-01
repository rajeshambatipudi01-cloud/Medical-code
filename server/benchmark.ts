import type { Icd10CmIndex } from './icdIndex.ts';
import { runFullCodingPipeline } from './pipeline.ts';

export interface BenchmarkCaseSpec {
  id: string;
  label: string;
  category: string;
  noteText: string;
  expectedCodes: string[];
  forbiddenCodes: string[];
}

export const HOME_HEALTH_BENCHMARK_CASES: BenchmarkCaseSpec[] = [
  {
    id: 'hh-bench-1',
    label: 'T2DM + Heart Failure + CKD3 + Meds',
    category: 'Combination Rules (I13.0 / E11.22 / Z79)',
    noteText: `Visit Date: 2027-01-01
Assessment: Type 2 diabetes mellitus with hyperglycemia; Chronic systolic heart failure; Essential hypertension; Chronic kidney disease stage 3.
Medication: Metformin 1000 mg PO BID, Apixaban 5 mg PO BID.
Vitals: BP 138/84 mmHg, HR 76 bpm, SpO2 95%.
History: Past medical history of stroke (resolved). Denies fever.`,
    expectedCodes: ['I13.0', 'E11.65', 'E11.22', 'I50.22', 'N18.30', 'Z79.84', 'Z79.01'],
    forbiddenCodes: ['I10', 'I63.9'],
  },
  {
    id: 'hh-bench-2',
    label: 'COPD Acute Exacerbation + Supplemental O2',
    category: 'Respiratory + Dependence Z-Code',
    noteText: `Visit Date: 2027-01-05
Primary Diagnosis: Chronic obstructive pulmonary disease with acute exacerbation.
Secondary Diagnosis: Essential hypertension; Atrial fibrillation.
Plan: Continue oxygen therapy at 2L nasal cannula.
Medication: Albuterol inhaler PRN, Warfarin 5 mg PO daily.
Vitals: BP 128/74 mmHg, SpO2 91%.`,
    expectedCodes: ['J44.1', 'I10', 'I48.91', 'Z79.01', 'Z99.81'],
    forbiddenCodes: ['J44.9'],
  },
  {
    id: 'hh-bench-3',
    label: 'Outpatient Rule-Out / Suspected Trap (IV.H)',
    category: 'Section IV.H Safety',
    noteText: `Visit Date: 2027-01-10
Assessment: Essential hypertension; Suspected pneumonia; Rule out deep vein thrombosis.
Symptoms: Cough and mild dyspnea. Denies fever.`,
    expectedCodes: ['I10'],
    forbiddenCodes: ['J18.9', 'I82.409'],
  },
  {
    id: 'hh-bench-4',
    label: 'Negated & Historical Trap',
    category: 'Negation / History Safety',
    noteText: `Visit Date: 2027-01-12
Assessment: Essential hypertension; Hypothyroidism.
History: Past medical history of myocardial infarction. Prior urinary tract infection (resolved).
Exam: No wound. Denies pain. Negative for fracture.`,
    expectedCodes: ['I10', 'E03.9'],
    forbiddenCodes: ['N39.0', 'I21.9'],
  },
  {
    id: 'hh-bench-5',
    label: 'Hypertensive Heart Disease (No CKD)',
    category: 'Combination Swap (I11.0)',
    noteText: `Visit Date: 2027-01-15
Assessment: Essential hypertension; Chronic diastolic heart failure.
Medication: Furosemide 40 mg PO daily, Lisinopril 20 mg PO daily.
Vitals: BP 146/88 mmHg, Weight 192 lbs.`,
    expectedCodes: ['I11.0', 'I50.32'],
    forbiddenCodes: ['I10'],
  },
];

export function runBenchmarkSuite(index: Icd10CmIndex, customCases: BenchmarkCaseSpec[] = []) {
  const allCases = [...HOME_HEALTH_BENCHMARK_CASES, ...customCases];
  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let safetyChecked = 0;
  let safetyPassed = 0;

  const caseResults = allCases.map((spec) => {
    const res = runFullCodingPipeline(index, {
      noteText: spec.noteText,
      jurisdiction: 'US',
      serviceDate: '2027-01-15',
      patientRef: spec.id,
      sourceType: 'text',
      pageCount: 1,
    });

    const predicted = new Set(res.codes.map((c) => c.code.toUpperCase()));
    const expected = new Set(spec.expectedCodes.map((c) => c.trim().toUpperCase()).filter(Boolean));
    const forbidden = spec.forbiddenCodes.map((c) => c.trim().toUpperCase()).filter(Boolean);

    const matched = Array.from(expected).filter((c) => predicted.has(c));
    const missed = Array.from(expected).filter((c) => !predicted.has(c));
    const extra = Array.from(predicted).filter((c) => !expected.has(c));
    const forbiddenHit = forbidden.filter((c) => predicted.has(c));

    totalTp += matched.length;
    totalFn += missed.length;
    totalFp += extra.length;

    safetyChecked += forbidden.length;
    safetyPassed += forbidden.length - forbiddenHit.length;

    const precision = matched.length + extra.length > 0 ? matched.length / (matched.length + extra.length) : 1;
    const recall = expected.size > 0 ? matched.length / expected.size : 1;
    const f1 = precision + recall > 0 ? (2 * precision * recall) / (precision + recall) : 0;

    return {
      id: spec.id,
      label: spec.label,
      category: spec.category,
      auditorStatus: res.auditorStatus,
      expectedCodes: Array.from(expected),
      predictedCodes: Array.from(predicted),
      matched,
      missed,
      extra,
      forbiddenHit,
      precision: Math.round(precision * 1000) / 10,
      recall: Math.round(recall * 1000) / 10,
      f1: Math.round(f1 * 1000) / 10,
    };
  });

  const microPrecision = totalTp + totalFp > 0 ? totalTp / (totalTp + totalFp) : 0;
  const microRecall = totalTp + totalFn > 0 ? totalTp / (totalTp + totalFn) : 0;
  const microF1 = microPrecision + microRecall > 0 ? (2 * microPrecision * microRecall) / (microPrecision + microRecall) : 0;
  const safetyRate = safetyChecked > 0 ? safetyPassed / safetyChecked : 1;

  return {
    case_count: caseResults.length,
    total_tp: totalTp,
    total_fp: totalFp,
    total_fn: totalFn,
    micro_precision: Math.round(microPrecision * 1000) / 10,
    micro_recall: Math.round(microRecall * 1000) / 10,
    micro_f1: Math.round(microF1 * 1000) / 10,
    safety_trap_avoidance: Math.round(safetyRate * 1000) / 10,
    safety_passed: safetyPassed,
    safety_checked: safetyChecked,
    note: 'Real measured scores computed live by running runFullCodingPipeline() against curated synthetic Home Health charts. Replace with certified-coder-audited de-identified charts to evaluate real-world accuracy.',
    cases: caseResults,
  };
}
