import { Icd10CmIndexCore } from './icdIndexCore.ts';
import { runFullCodingPipeline } from './pipeline.ts';

export interface BenchmarkCase {
  id: string;
  title: string;
  noteText: string;
  expectedCodes: string[];
  forbiddenCodes: string[];
}

export interface BenchmarkCaseResult {
  id: string;
  title: string;
  expectedCodes: string[];
  actualCodes: string[];
  truePositives: string[];
  falsePositives: string[];
  falseNegatives: string[];
  safetyTrapsAvoided: string[];
  safetyTrapsHit: string[];
  precision: number;
  recall: number;
  f1: number;
}

export interface BenchmarkSummary {
  caseCount: number;
  totalTp: number;
  totalFp: number;
  totalFn: number;
  microPrecision: number;
  microRecall: number;
  microF1: number;
  safetyPassed: number;
  safetyTotal: number;
  cases: BenchmarkCaseResult[];
}

export const SYNTHETIC_BENCHMARK_CASES: BenchmarkCase[] = [
  {
    id: 'hh-1',
    title: 'Complex Cardio-Renal Diabetes SOC',
    noteText: [
      'Start of Care. Homebound due to taxing effort and gait instability.',
      'Assessment:',
      '1. Essential hypertension.',
      '2. Type 2 diabetes mellitus with hyperglycemia, no fever.',
      '3. Chronic systolic heart failure, without edema.',
      '4. Chronic kidney disease stage 3a.',
      'Medications: Metformin 500mg BID, Warfarin 3mg daily.',
      'Rule out pneumonia.',
    ].join('\n'),
    expectedCodes: ['I13.0', 'E11.65', 'E11.22', 'I50.22', 'N18.31', 'Z79.84', 'Z79.01'],
    forbiddenCodes: ['I10', 'E11.9', 'J18.9'],
  },
  {
    id: 'hh-2',
    title: 'Sacral Ulcer with Trailing Negation',
    noteText: [
      'Skilled nursing for wound care and dressing changes.',
      'Assessment:',
      '1. Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection.',
      '2. Essential hypertension.',
      '3. COPD with acute exacerbation on 2L supplemental oxygen.',
      'No pressure ulcer of heel.',
    ].join('\n'),
    expectedCodes: ['L89.152', 'I10', 'J44.1', 'Z99.81'],
    forbiddenCodes: ['L89.609', 'J44.9'],
  },
  {
    id: 'hh-3',
    title: 'CKD Stage 3 Prose Guard',
    noteText: [
      'History of present illness: Chronic kidney disease stage 3 a week ago had routine labs reviewed.',
      'No history of heart failure.',
    ].join('\n'),
    expectedCodes: ['N18.30'],
    forbiddenCodes: ['N18.31', 'N18.32', 'I50.9'],
  },
  {
    id: 'hh-4',
    title: 'PDF Split-Line CKD 3b + T2DM',
    noteText: [
      '[Page 1]',
      'Type 2 diabetes mellitus with hyperglycemia.',
      'Chronic kidney disease stage 3',
      'b',
      'Long-term insulin therapy (glargine).',
    ].join('\n'),
    expectedCodes: ['E11.65', 'E11.22', 'N18.32', 'Z79.4'],
    forbiddenCodes: ['N18.30', 'E11.9'],
  },
  {
    id: 'hh-5',
    title: 'T2DM + Diabetic Polyneuropathy + CKD 4',
    noteText: [
      'Assessment:',
      'Essential hypertension.',
      'Type 2 diabetes mellitus.',
      'Diabetic polyneuropathy.',
      'Chronic kidney disease stage 4.',
    ].join('\n'),
    expectedCodes: ['I12.9', 'E11.42', 'E11.22', 'N18.4'],
    forbiddenCodes: ['E10.42', 'E11.65', 'E11.9', 'I10'],
  },
  {
    id: 'hh-6',
    title: 'HTN + Chronic Diastolic HF Combination',
    noteText: [
      'Assessment:',
      'Essential hypertension.',
      'Chronic diastolic heart failure.',
      'History of sacral pressure ulcer stage 3, resolved.',
    ].join('\n'),
    expectedCodes: ['I11.0', 'I50.32'],
    forbiddenCodes: ['I10', 'L89.153'],
  },
  {
    id: 'hh-7',
    title: 'CKD + Anemia, BPH/LUTS & Asthma Subtype',
    noteText: [
      'Assessment:',
      'Chronic kidney disease stage 3b.',
      'Anemia.',
      'Benign prostatic hyperplasia with lower urinary tract symptoms.',
      'Moderate persistent asthma.',
      'Chronic venous insufficiency.',
      'Lymphedema of bilateral legs.',
      'No history of DVT.',
    ].join('\n'),
    expectedCodes: ['N18.32', 'D63.1', 'N40.1', 'J45.40', 'I87.2', 'I89.0'],
    forbiddenCodes: ['D64.9', 'N40.0', 'J45.909', 'Z86.718'],
  },
  {
    id: 'hh-8',
    title: 'Post-Stroke Hemiplegia, T2DM Autonomic & DVT History',
    noteText: [
      'Assessment:',
      'Hemiplegia following cerebral infarction affecting left non-dominant side.',
      'Type 2 diabetes mellitus with diabetic autonomic neuropathy.',
      'Personal history of DVT.',
      'Chronic pain.',
      'Unsteadiness on feet.',
      'Rule out diabetic foot ulcer.',
    ].join('\n'),
    expectedCodes: ['I69.354', 'E11.43', 'Z86.718', 'G89.29', 'R26.81'],
    forbiddenCodes: ['E11.42', 'E11.9', 'E11.621'],
  },
];

export function runBenchmarkSuite(index: Icd10CmIndexCore): BenchmarkSummary {
  let totalTp = 0;
  let totalFp = 0;
  let totalFn = 0;
  let safetyPassed = 0;
  let safetyTotal = 0;

  const cases: BenchmarkCaseResult[] = SYNTHETIC_BENCHMARK_CASES.map((c) => {
    const out = runFullCodingPipeline(index, {
      noteText: c.noteText,
      jurisdiction: 'US',
      serviceDate: '2026-10-15',
      patientRef: c.id.toUpperCase(),
    });
    const actualCodes = out.codes.map((x) => x.code);
    const actualSet = new Set(actualCodes);
    const expectedSet = new Set(c.expectedCodes);

    const tp = c.expectedCodes.filter((code) => actualSet.has(code));
    const fp = actualCodes.filter((code) => !expectedSet.has(code));
    const fn = c.expectedCodes.filter((code) => !actualSet.has(code));
    const safetyTrapsAvoided = c.forbiddenCodes.filter((code) => !actualSet.has(code));
    const safetyTrapsHit = c.forbiddenCodes.filter((code) => actualSet.has(code));

    totalTp += tp.length;
    totalFp += fp.length;
    totalFn += fn.length;
    safetyPassed += safetyTrapsAvoided.length;
    safetyTotal += c.forbiddenCodes.length;

    const precision = tp.length + fp.length === 0 ? 100 : Math.round((tp.length / (tp.length + fp.length)) * 1000) / 10;
    const recall = tp.length + fn.length === 0 ? 100 : Math.round((tp.length / (tp.length + fn.length)) * 1000) / 10;
    const f1 = precision + recall === 0 ? 0 : Math.round(((2 * precision * recall) / (precision + recall)) * 10) / 10;

    return {
      id: c.id,
      title: c.title,
      expectedCodes: c.expectedCodes,
      actualCodes,
      truePositives: tp,
      falsePositives: fp,
      falseNegatives: fn,
      safetyTrapsAvoided,
      safetyTrapsHit,
      precision,
      recall,
      f1,
    };
  });

  const microPrecision = totalTp + totalFp === 0 ? 100 : Math.round((totalTp / (totalTp + totalFp)) * 1000) / 10;
  const microRecall = totalTp + totalFn === 0 ? 100 : Math.round((totalTp / (totalTp + totalFn)) * 1000) / 10;
  const microF1 =
    microPrecision + microRecall === 0
      ? 0
      : Math.round(((2 * microPrecision * microRecall) / (microPrecision + microRecall)) * 10) / 10;

  return {
    caseCount: cases.length,
    totalTp,
    totalFp,
    totalFn,
    microPrecision,
    microRecall,
    microF1,
    safetyPassed,
    safetyTotal,
    cases,
  };
}
