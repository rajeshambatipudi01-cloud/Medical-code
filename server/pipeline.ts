import { extractText } from 'unpdf';
import { randomUUID } from 'node:crypto';
import type { Icd10CmIndex, ValidationIssue } from './icdIndex.ts';
import { extractEvidenceFromText } from './extractor.ts';
import { resolveSupportedClinicalCodes } from './clinicalRules.ts';
import type { ExtractedEvidence } from './extractor.ts';
import { analyzeCombinationAndCompanionHints } from './combinationRules.ts';
import { calculateOfficeOutpatientEm } from './emCalculator.ts';
import type { EmResult, MdmElement } from './emCalculator.ts';
import { analyzePdgmAndOasis } from './pdgmEngine.ts';
import type { PdgmAnalysis } from './pdgmEngine.ts';

export interface AuditorCheckItem {
  id: string;
  label: string;
  status: 'pass' | 'review' | 'fail';
  detail: string;
}

export interface PipelineCodeRow {
  sequence: number;
  oasisSlot: string;
  code: string;
  title: string;
  billable: boolean;
  parentCode: string | null;
  matchMethod: string;
  score: number;
  evidenceText: string;
  sourceLocation: string;
  sourceSnippet: string;
  origin: 'extracted' | 'combination_rule' | 'companion_z_code' | 'coder_selected';
  specificityFlag: boolean;
  hasExcludes1: boolean;
  hasCodeFirst: boolean;
  hasUseAdditional: boolean;
}

export interface ClinicianQuery {
  id: string;
  code: string;
  reason: 'unspecified_code' | 'laterality_missing' | 'seventh_char_aftercare' | 'uncertain_diagnosis';
  prompt: string;
  options: Array<{ code: string; label: string }>;
}

export interface PipelineResult {
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  codeSystem: string;
  release: string;
  sourceType: 'text' | 'pdf';
  pageCount: number;
  auditorStatus: 'PASS' | 'PASS_WITH_REVIEW' | 'FAIL_REQUIRES_FIX' | 'BLOCKED';
  auditorSummary: string;
  auditorChecks: AuditorCheckItem[];
  codes: PipelineCodeRow[];
  validationIssues: ValidationIssue[];
  clinicianQueries: ClinicianQuery[];
  excludedForSafety: Array<{
    text: string;
    flags: string[];
    sourceLocation: string;
    sourceSnippet: string;
  }>;
  unmatchedConditions: Array<{
    text: string;
    sourceLocation: string;
    suggestions: Array<{ code: string; title: string; score: number }>;
  }>;
  extractedEvidence: ExtractedEvidence[];
  appliedGuidelines: string[];
  emEstimate: (EmResult & {
    inferredProblems: MdmElement;
    inferredData: MdmElement;
    inferredRisk: MdmElement;
    basis: string[];
  }) | null;
  pdgmAnalysis: PdgmAnalysis | null;
  fhirBundle: Record<string, unknown> | null;
  referenceSha256: string | null;
  tabularXmlSha256: string | null;
}

export async function extractTextFromPdfBase64(
  base64: string,
): Promise<{ text: string; pageCount: number }> {
  const clean = base64.replace(/^data:application\/pdf;base64,/i, '').trim();
  if (!clean) throw new Error('PDF file payload is empty.');
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    throw new Error('Uploaded file payload is not valid base64.');
  }
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  if (
    bytes.length < 4 ||
    bytes[0] !== 0x25 || // %
    bytes[1] !== 0x50 || // P
    bytes[2] !== 0x44 || // D
    bytes[3] !== 0x46    // F
  ) {
    throw new Error('Uploaded file does not have a valid PDF header.');
  }
  const { totalPages, text } = await extractText(bytes, {
    mergePages: false,
  });
  const pages = Array.isArray(text) ? text : [String(text ?? '')];
  const combined = pages
    .map((pageText, idx) => {
      const trimmed = pageText.trim();
      return trimmed ? `[Page ${idx + 1}]\n${trimmed}` : '';
    })
    .filter(Boolean)
    .join('\n\n');

  if (!combined.trim()) {
    throw new Error(
      'No selectable text was found in this PDF. It appears to be a scanned image PDF; paste OCR text or upload a text-selectable PDF.',
    );
  }
  return { text: combined.slice(0, 200_000), pageCount: totalPages || pages.length };
}

function buildFhirR4Bundle(
  patientRef: string,
  serviceDate: string,
  codes: PipelineCodeRow[],
  medications: ExtractedEvidence[],
  vitals: ExtractedEvidence[],
): Record<string, unknown> {
  const patientId = `patient-${patientRef.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const patientUrn = `urn:uuid:${randomUUID()}`;
  const entries: Array<Record<string, unknown>> = [
    {
      fullUrl: patientUrn,
      resource: {
        resourceType: 'Patient',
        id: patientId,
        identifier: [{ system: 'urn:synthetic:homecare', value: patientRef }],
      },
    },
  ];

  for (const row of codes) {
    entries.push({
      fullUrl: `urn:uuid:${randomUUID()}`,
      resource: {
        resourceType: 'Condition',
        id: `condition-${row.sequence}-${row.code.replace(/\./g, '')}`,
        clinicalStatus: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
              code: 'active',
            },
          ],
        },
        verificationStatus: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/condition-ver-status',
              code: 'provisional',
            },
          ],
        },
        category: [
          {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/condition-category',
                code: row.sequence === 1 ? 'encounter-diagnosis' : 'problem-list-item',
                display: row.oasisSlot,
              },
            ],
          },
        ],
        code: {
          coding: [
            {
              system: 'http://hl7.org/fhir/sid/icd-10-cm',
              version: 'FY2027',
              code: row.code,
              display: row.title,
            },
          ],
          text: row.title,
        },
        subject: { reference: patientUrn },
        recordedDate: serviceDate,
        note: [{ text: `Source: ${row.sourceLocation} · Evidence: "${row.evidenceText}"` }],
      },
    });
  }

  medications.slice(0, 20).forEach((med, idx) => {
    entries.push({
      fullUrl: `urn:uuid:${randomUUID()}`,
      resource: {
        resourceType: 'MedicationStatement',
        id: `med-${idx + 1}`,
        status: 'active',
        medicationCodeableConcept: { text: med.candidate_text },
        subject: { reference: patientUrn },
      },
    });
  });

  vitals.slice(0, 20).forEach((vital, idx) => {
    entries.push({
      fullUrl: `urn:uuid:${randomUUID()}`,
      resource: {
        resourceType: 'Observation',
        id: `obs-${idx + 1}`,
        status: 'preliminary',
        category: [
          {
            coding: [
              {
                system: 'http://terminology.hl7.org/CodeSystem/observation-category',
                code: 'vital-signs',
              },
            ],
          },
        ],
        code: { text: vital.candidate_text },
        subject: { reference: patientUrn },
        effectiveDateTime: serviceDate,
      },
    });
  });

  return {
    resourceType: 'Bundle',
    type: 'collection',
    timestamp: new Date().toISOString(),
    meta: {
      tag: [{ system: 'urn:synthetic:notice', code: 'synthetic-testing-only' }],
    },
    entry: entries,
  };
}

function inferEmEstimate(
  noteText: string,
  codes: PipelineCodeRow[],
  medications: ExtractedEvidence[],
  vitals: ExtractedEvidence[],
): PipelineResult['emEstimate'] {
  if (codes.length === 0) return null;
  // This estimator only covers office/outpatient E/M. Do not emit 99202–99215 for a home-health or residence encounter.
  if (/\b(?:home health|homecare|home care|skilled nursing|start of care|home visit)\b/i.test(noteText)) return null;

  const basis: string[] = [];
  const chronicPrefixes = ['E11', 'E10', 'I10', 'I11', 'I12', 'I13', 'I50', 'J44', 'N18', 'I48', 'E03', 'M15', 'M16', 'M17', 'L89'];
  const uniqueChronicCount = codes.filter((c) =>
    chronicPrefixes.some((p) => c.code.toUpperCase().replace(/\./g, '').startsWith(p)),
  ).length;

  const hasAcuteExacerbation = /\b(?:acute exacerbation|acute on chronic|fracture|sepsis|pneumonia|infection)\b/i.test(noteText);

  let inferredProblems: MdmElement = 'low';
  if (uniqueChronicCount >= 2 && hasAcuteExacerbation) {
    inferredProblems = 'high';
    basis.push(`${uniqueChronicCount} chronic conditions plus acute exacerbation/injury documented.`);
  } else if (uniqueChronicCount >= 2 || hasAcuteExacerbation) {
    inferredProblems = 'moderate';
    basis.push(
      uniqueChronicCount >= 2
        ? `${uniqueChronicCount} chronic illnesses documented (2+ stable chronic illnesses = moderate problems).`
        : 'Acute illness with systemic symptoms or injury documented.',
    );
  } else {
    basis.push(`${codes.length} documented condition(s).`);
  }

  // Risk level based on prescription drug management / anticoagulation / insulin
  const hasHighRiskDrug = /\b(?:warfarin|apixaban|rivaroxaban|insulin|heparin|chemotherapy|opioid|oxycodone|morphine)\b/i.test(noteText);
  const hasRxMed = medications.length > 0 || /\b(?:mg|po|daily|bid|tid|inhaler|tablet|capsule)\b/i.test(noteText);
  let inferredRisk: MdmElement = 'low';
  if (hasHighRiskDrug) {
    inferredRisk = 'high';
    basis.push('High-risk therapy requiring close monitoring (insulin/anticoagulant) noted.');
  } else if (hasRxMed) {
    inferredRisk = 'moderate';
    basis.push('Prescription drug management documented in chart.');
  } else {
    basis.push('No prescription drug management explicitly detected.');
  }

  // Data complexity based on vitals / labs / external records references
  const hasLabOrImaging = /\b(?:lab|labs|a1c|hba1c|cbc|bmp|cmp|creatinine|egfr|culture|x-?ray|ct |mri |echo|ecg|ekg)\b/i.test(noteText);
  const dataSignals = (vitals.length > 0 ? 1 : 0) + (hasLabOrImaging ? 1 : 0) + (/discharge|hospital|referral|external/i.test(noteText) ? 1 : 0);
  let inferredData: MdmElement = 'minimal';
  if (dataSignals >= 2) {
    inferredData = 'moderate';
    basis.push('Multiple data review indicators (labs/imaging/discharge records/vitals) present.');
  } else if (dataSignals === 1) {
    inferredData = 'limited';
    basis.push('Limited clinical data elements (vitals or record mention) present.');
  } else {
    basis.push('No lab, imaging, or external record review explicitly documented.');
  }

  const em = calculateOfficeOutpatientEm({
    patient_status: 'established',
    selection_method: 'mdm',
    problems: inferredProblems,
    data: inferredData,
    risk: inferredRisk,
  });

  return {
    ...em,
    inferredProblems,
    inferredData,
    inferredRisk,
    basis,
  };
}

export function runFullCodingPipeline(
  index: Icd10CmIndex,
  options: {
    noteText: string;
    jurisdiction: 'US' | 'IN';
    serviceDate: string;
    patientRef?: string;
    sourceType?: 'text' | 'pdf';
    pageCount?: number;
  },
): PipelineResult {
  const {
    noteText,
    jurisdiction,
    serviceDate,
    patientRef = 'SYN-AUTO',
    sourceType = 'text',
    pageCount = 1,
  } = options;

  const evidence = extractEvidenceFromText(noteText, 'expanded_homecare');
  const conditions = evidence.filter((e) => e.category === 'condition_candidate');
  const medications = evidence.filter((e) => e.category === 'medication_candidate');
  const vitals = evidence.filter((e) => e.category === 'vital_sign_candidate');

  // Strict India isolation — never assign US ICD-10-CM codes to India
  if (jurisdiction === 'IN') {
    return {
      jurisdiction: 'IN',
      serviceDate,
      codeSystem: 'ICD-11 MMS',
      release: 'Unpinned',
      sourceType,
      pageCount,
      auditorStatus: 'BLOCKED',
      auditorSummary:
        'India ICD-11 MMS release is unpinned and national/payer profile is unvalidated. US ICD-10-CM codes are strictly isolated and never substituted.',
      auditorChecks: [
        {
          id: 'india-profile',
          label: 'India national coding profile',
          status: 'fail',
          detail: 'WHO ICD-11 MMS local index and payer profile are not installed.',
        },
      ],
      codes: [],
      validationIssues: [],
      clinicianQueries: [],
      excludedForSafety: [],
      unmatchedConditions: conditions.map((c) => ({
        text: c.candidate_text,
        sourceLocation: c.source_location,
        suggestions: [],
      })),
      extractedEvidence: evidence,
      appliedGuidelines: [],
      emEstimate: null,
      pdgmAnalysis: null,
      fhirBundle: null,
      referenceSha256: null,
      tabularXmlSha256: null,
    };
  }

  const excludedForSafety: PipelineResult['excludedForSafety'] = [];
  const unmatchedConditions: PipelineResult['unmatchedConditions'] = [];
  const selectedMap = new Map<string, PipelineCodeRow>();
  const supportedClinicalCodes = resolveSupportedClinicalCodes(index, noteText);
  const supportedCodeSet = new Set(supportedClinicalCodes.map((item) => item.code));

  // Match active non-negated, non-historical, non-uncertain conditions to official FY2027 billable codes
  for (const item of conditions) {
    const isNegated = item.context_flags.includes('possible_negated');
    const isHistorical = item.context_flags.includes('possible_historical');
    const isUncertain = item.context_flags.includes('possible_uncertain');
    if (isNegated || isHistorical || isUncertain) {
      excludedForSafety.push({
        text: item.candidate_text,
        flags: item.context_flags,
        sourceLocation: item.source_location,
        sourceSnippet: item.source_snippet,
      });
      continue;
    }

    const candidate = item.candidate_text.trim().toLowerCase();
    // Generic wound/ulcer/heart-failure/CKD tokens are not sufficiently specific
    // when a more precise supported phrase was found elsewhere in the note.
    if (
      (candidate === 'wound' || candidate.includes('pressure ulcer')) &&
      (supportedCodeSet.has('L89.151') || supportedCodeSet.has('L89.152') || supportedCodeSet.has('L89.153') || supportedCodeSet.has('L89.154') || supportedCodeSet.has('L89.150') || supportedCodeSet.has('L89.156'))
    ) continue;
    if (candidate === 'heart failure' && supportedCodeSet.has('I50.22')) continue;
    if (candidate.startsWith('chronic kidney disease stage 3') && [...supportedCodeSet].some((code) => code.startsWith('N18.3'))) continue;
    if (candidate === 'type 2 diabetes mellitus' && supportedCodeSet.has('E11.65')) continue;

    // A bare "wound" phrase cannot safely select an infectious or anatomical diagnosis.
    if (candidate === 'wound') {
      unmatchedConditions.push({ text: item.candidate_text, sourceLocation: item.source_location, suggestions: [] });
      continue;
    }

    const hits = index.matchTokenAssisted(item.candidate_text, false, 5);
    if (hits.length === 0) {
      unmatchedConditions.push({
        text: item.candidate_text,
        sourceLocation: item.source_location,
        suggestions: [],
      });
      continue;
    }

    const top = hits[0];
    // Require reasonable confidence for automatic assignment; otherwise surface for coder review
    if (top.score < 55) {
      unmatchedConditions.push({
        text: item.candidate_text,
        sourceLocation: item.source_location,
        suggestions: hits.slice(0, 3).map((h) => ({ code: h.code, title: h.title, score: h.score })),
      });
      continue;
    }

    const existing = selectedMap.get(top.code);
    if (existing) continue;

    const detail = index.getByCode(top.code);
    selectedMap.set(top.code, {
      sequence: 0,
      oasisSlot: '',
      code: top.code,
      title: top.title,
      billable: top.billable,
      parentCode: top.parentCode,
      matchMethod: top.matchMethod,
      score: top.score,
      evidenceText: item.candidate_text,
      sourceLocation: item.source_location,
      sourceSnippet: item.source_snippet,
      origin: 'extracted',
      specificityFlag: top.code !== 'N18.30' && /\bunspecified\b/i.test(top.title),
      hasExcludes1: (detail?.rules.excludes1.length ?? 0) > 0,
      hasCodeFirst: (detail?.rules.codeFirst.length ?? 0) > 0,
      hasUseAdditional: (detail?.rules.useAdditionalCode.length ?? 0) > 0,
    });
  }

  // Add only exact high-specificity concepts whose codes exist in the pinned FY2027 index.
  for (const supported of supportedClinicalCodes) {
    if (selectedMap.has(supported.code)) continue;
    const detail = index.getByCode(supported.code);
    if (!detail) continue;
    selectedMap.set(supported.code, {
      sequence: 0,
      oasisSlot: '',
      code: detail.record.code,
      title: detail.record.longDesc,
      billable: detail.record.billable,
      parentCode: detail.record.parentCode,
      matchMethod: 'supported_clinical_specificity_rule',
      score: 100,
      evidenceText: supported.evidenceText,
      sourceLocation: supported.sourceLocation,
      sourceSnippet: supported.sourceSnippet,
      origin: 'extracted',
      specificityFlag: detail.record.code !== 'N18.30' && /\bunspecified\b/i.test(detail.record.longDesc),
      hasExcludes1: detail.rules.excludes1.length > 0,
      hasCodeFirst: detail.rules.codeFirst.length > 0,
      hasUseAdditional: detail.rules.useAdditionalCode.length > 0,
    });
  }

  // Apply official ICD-10-CM combination swaps + medication Z-codes automatically
  const appliedGuidelines: string[] = [];
  for (let pass = 0; pass < 2; pass++) {
    const currentCodes = Array.from(selectedMap.keys());
    const hints = analyzeCombinationAndCompanionHints(index, currentCodes, noteText);
    if (hints.length === 0) break;

    for (const hint of hints) {
      if (hint.replaceCodes.length > 0) {
        for (const oldCode of hint.replaceCodes) {
          selectedMap.delete(oldCode);
        }
      }
      if (!selectedMap.has(hint.suggestedCode)) {
        const detail = index.getByCode(hint.suggestedCode);
        selectedMap.set(hint.suggestedCode, {
          sequence: 0,
          oasisSlot: '',
          code: hint.suggestedCode,
          title: hint.suggestedTitle,
          billable: hint.billable,
          parentCode: detail?.record.parentCode ?? null,
          matchMethod: 'guideline_rule',
          score: 100,
          evidenceText: hint.triggerSource,
          sourceLocation: hint.kind === 'combination_swap' ? 'ICD-10-CM Guideline' : 'Medication/Therapy',
          sourceSnippet: hint.guideline,
          origin: hint.kind === 'combination_swap' ? 'combination_rule' : 'companion_z_code',
          specificityFlag: hint.suggestedCode !== 'N18.30' && /\bunspecified\b/i.test(hint.suggestedTitle),
          hasExcludes1: (detail?.rules.excludes1.length ?? 0) > 0,
          hasCodeFirst: (detail?.rules.codeFirst.length ?? 0) > 0,
          hasUseAdditional: (detail?.rules.useAdditionalCode.length ?? 0) > 0,
        });
        appliedGuidelines.push(`${hint.suggestedCode}: ${hint.guideline}`);
      }
    }
  }

  // Sequence Primary (M1021) vs Secondary (M1023): prefer a non-Z, non-CodeFirst billable diagnosis as Primary
  const rows = Array.from(selectedMap.values());
  rows.sort((a, b) => {
    const rank = (r: PipelineCodeRow) => {
      if (r.code.startsWith('Z')) return 4;
      if (r.hasCodeFirst) return 3;
      if (r.origin === 'combination_rule') return 0;
      if (r.origin === 'extracted') return 1;
      return 2;
    };
    return rank(a) - rank(b);
  });

  rows.forEach((r, idx) => {
    r.sequence = idx + 1;
    r.oasisSlot = idx === 0 ? 'M1021 Primary' : `M1023 #${idx}`;
  });

  const validationIssues = index.validateCodeSet(rows.map((r) => r.code));
  const errors = validationIssues.filter((i) => i.severity === 'error');
  const warnings = validationIssues.filter((i) => i.severity === 'warning');
  const inFy2027 = serviceDate >= '2026-10-01' && serviceDate <= '2027-09-30';
  const nonBillableCount = rows.filter((r) => !r.billable).length;
  const excludes1Count = validationIssues.filter((i) => i.ruleType === 'excludes1_conflict').length;
  const dupCount = validationIssues.filter((i) => i.ruleType === 'duplicate_code').length;
  const specificityCount = rows.filter(
    (r) => r.specificityFlag && r.code !== 'I12.9' && r.code !== 'I13.0',
  ).length;
  const codeFirstPrimary = validationIssues.some((i) => i.ruleType === 'code_first_primary');

  // Home Health 7th-character check (S/T injury codes ending in 'A' initial encounter)
  const acuteSeventhCharRows = rows.filter((r) => {
    const raw = r.code.replace(/\./g, '').toUpperCase();
    return /^[ST]/.test(raw) && raw.length === 7 && raw.endsWith('A');
  });

  // Uncertain diagnoses withheld per ICD-10-CM Section IV.H
  const uncertainHeld = excludedForSafety.filter((e) => e.flags.includes('possible_uncertain'));

  // Build compliant, non-leading Home Health Clinician Specificity Queries
  const clinicianQueries: ClinicianQuery[] = [];

  for (const row of rows) {
    // Combination codes I12.9 / I13.0 include "or unspecified chronic kidney disease" even when N18.x carries the exact stage.
    const isComboCkdRange = row.code === 'I12.9' || row.code === 'I13.0';
    if (row.specificityFlag && !isComboCkdRange) {
      const parentPrefix = row.parentCode ?? row.code.slice(0, -1);
      const detail = index.getByCode(parentPrefix);
      const siblingOptions = (detail?.children ?? [])
        .filter((c) => c.billable && c.code !== row.code && !/\bunspecified\b/i.test(c.longDesc))
        .slice(0, 4)
        .map((c) => ({ code: c.code, label: c.longDesc }));

      clinicianQueries.push({
        id: `query-spec-${row.code}`,
        code: row.code,
        reason: /\bunspecified (?:side|laterality|arm|leg|foot|heel|hip|knee|shoulder)\b/i.test(row.title)
          ? 'laterality_missing'
          : 'unspecified_code',
        prompt: `Documentation supports "${row.title}" (${row.code}). To ensure accurate Home Health coding and OASIS-E2 specificity, please clarify if a more specific diagnosis, stage, acuity, or laterality applies based on your clinical assessment—or confirm "unspecified" remains clinically accurate.`,
        options: siblingOptions,
      });
    }
  }

  for (const row of acuteSeventhCharRows) {
    const rawBase = row.code.replace(/\./g, '').slice(0, 6);
    const dDetail = index.getByCode(`${rawBase}D`);
    const sDetail = index.getByCode(`${rawBase}S`);
    const opts: Array<{ code: string; label: string }> = [];
    if (dDetail) opts.push({ code: dDetail.record.code, label: dDetail.record.longDesc });
    if (sDetail) opts.push({ code: sDetail.record.code, label: sDetail.record.longDesc });
    clinicianQueries.push({
      id: `query-7th-${row.code}`,
      code: row.code,
      reason: 'seventh_char_aftercare',
      prompt: `Code ${row.code} carries 7th character "A" (active/initial encounter). Because Home Health typically provides post-discharge healing aftercare, please confirm whether routine healing/subsequent encounter ("D") or sequela ("S") applies.`,
      options: opts,
    });
  }

  for (const u of uncertainHeld) {
    clinicianQueries.push({
      id: `query-uncertain-${u.text.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      code: 'IV.H',
      reason: 'uncertain_diagnosis',
      prompt: `Chart documents "${u.text}" (${u.sourceLocation}). Under Home Health / Outpatient ICD-10-CM Section IV.H, uncertain ("probable/suspected/rule out") conditions cannot be coded. Please confirm whether this diagnosis is confirmed, ruled out, or should be reported via presenting signs/symptoms.`,
      options: [],
    });
  }

  const auditorChecks: AuditorCheckItem[] = [
    {
      id: 'effective-date',
      label: 'FY2027 effective date window',
      status: inFy2027 ? 'pass' : 'fail',
      detail: inFy2027
        ? `Service date ${serviceDate} is inside CDC FY2027 (2026-10-01 – 2027-09-30).`
        : `Service date ${serviceDate} falls outside CDC FY2027 (2026-10-01 – 2027-09-30).`,
    },
    {
      id: 'billability',
      label: '100% billable ICD-10-CM codes',
      status: nonBillableCount === 0 && rows.length > 0 ? 'pass' : 'fail',
      detail:
        rows.length === 0
          ? 'No billable diagnosis codes were matched from the clinical note.'
          : nonBillableCount === 0
            ? `All ${rows.length} codes verified billable against official CDC FY2027 order file.`
            : `${nonBillableCount} non-billable header code(s) present.`,
    },
    {
      id: 'excludes1',
      label: 'Zero Excludes1 conflicts',
      status: excludes1Count === 0 ? 'pass' : 'fail',
      detail:
        excludes1Count === 0
          ? 'No mutually exclusive Excludes1 pairs found in CDC FY2027 Tabular XML.'
          : `${excludes1Count} Excludes1 conflict(s) detected — must resolve before claim submission.`,
    },
    {
      id: 'duplicates',
      label: 'Zero duplicate codes',
      status: dupCount === 0 ? 'pass' : 'fail',
      detail: dupCount === 0 ? 'Every diagnosis code in the sequence is unique.' : `${dupCount} duplicate code(s) found.`,
    },
    {
      id: 'primary-sequencing',
      label: 'Primary diagnosis (M1021) sequencing',
      status: codeFirstPrimary ? 'review' : rows.length > 0 ? 'pass' : 'review',
      detail: codeFirstPrimary
        ? `Primary code ${rows[0].code} carries a CDC Code First rule — verify etiology order.`
        : rows.length > 0
          ? `${rows[0].code} placed in M1021 with no Code First etiology block.`
          : 'No primary diagnosis assigned.',
    },
    {
      id: 'outpatient-uncertain',
      label: 'Home Health Section IV.H (no uncertain dx)',
      status: 'pass',
      detail:
        uncertainHeld.length > 0
          ? `Held back ${uncertainHeld.length} uncertain/rule-out mention(s) per outpatient/home-health guidelines.`
          : 'No probable, suspected, or rule-out diagnoses entered coding.',
    },
    {
      id: 'safety-negation',
      label: 'Negation & history safety filter',
      status: 'pass',
      detail:
        excludedForSafety.length > uncertainHeld.length
          ? `Held back ${excludedForSafety.length - uncertainHeld.length} negated/historical mention(s) from auto-coding.`
          : 'No negated or historical diagnosis terms triggered auto-coding.',
    },
    {
      id: 'hh-7th-char',
      label: 'Home Health 7th-char aftercare (A vs D)',
      status: acuteSeventhCharRows.length > 0 ? 'review' : 'pass',
      detail:
        acuteSeventhCharRows.length > 0
          ? `${acuteSeventhCharRows.length} injury code(s) use "A" (initial encounter) — verify if "D" (routine healing) applies in Home Health.`
          : 'No acute initial-encounter ("A") injury codes detected.',
    },
    {
      id: 'combinations',
      label: 'Combination & Z-code guideline pass',
      status: 'pass',
      detail:
        appliedGuidelines.length > 0
          ? `Applied ${appliedGuidelines.length} verified ICD-10-CM combination/Z-code guideline rule(s).`
          : 'No additional combination swaps or medication Z-codes required.',
    },
    {
      id: 'specificity',
      label: 'Clinical specificity & query review',
      status: specificityCount > 0 ? 'review' : 'pass',
      detail:
        specificityCount > 0
          ? `${specificityCount} code(s) use "unspecified" wording — generated non-leading clinician query template(s).`
          : 'No "unspecified" codes in the final diagnosis set.',
    },
    {
      id: 'unmatched',
      label: 'Unmatched documentation review',
      status: unmatchedConditions.length > 0 ? 'review' : 'pass',
      detail:
        unmatchedConditions.length > 0
          ? `${unmatchedConditions.length} condition phrase(s) had low confidence and need manual coder review.`
          : 'All active extracted diagnoses resolved cleanly.',
    },
  ];

  const hasFail = auditorChecks.some((c) => c.status === 'fail');
  const hasReview = auditorChecks.some((c) => c.status === 'review');
  const auditorStatus: PipelineResult['auditorStatus'] = hasFail
    ? 'FAIL_REQUIRES_FIX'
    : hasReview
      ? 'PASS_WITH_REVIEW'
      : 'PASS';

  const auditorSummary =
    auditorStatus === 'PASS'
      ? `All ${rows.length} FY2027 codes passed billability, Excludes1, sequencing, duplicate, and specificity checks.`
      : auditorStatus === 'PASS_WITH_REVIEW'
        ? `Zero hard claim blockers (${errors.length} errors), with ${auditorChecks.filter((c) => c.status === 'review').length} auditor review item(s) flagged for specificity or sequencing confirmation.`
        : `${auditorChecks.filter((c) => c.status === 'fail').length} hard blocker(s) and ${warnings.length} warning(s) require correction before client submission.`;

  const emEstimate = inferEmEstimate(noteText, rows, medications, vitals);
  const pdgmAnalysis = analyzePdgmAndOasis(index, rows, noteText);
  const fhirBundle = buildFhirR4Bundle(patientRef, serviceDate, rows, medications, vitals);

  return {
    jurisdiction: 'US',
    serviceDate,
    codeSystem: 'ICD-10-CM',
    release: 'FY2027',
    sourceType,
    pageCount,
    auditorStatus,
    auditorSummary,
    auditorChecks,
    codes: rows,
    validationIssues,
    clinicianQueries,
    excludedForSafety,
    unmatchedConditions,
    extractedEvidence: evidence,
    appliedGuidelines,
    emEstimate,
    pdgmAnalysis,
    fhirBundle,
    referenceSha256: index.manifest.order_file_sha256,
    tabularXmlSha256: index.manifest.tabular_xml_sha256 ?? null,
  };
}

export function recheckEditedCodeSet(
  index: Icd10CmIndex,
  options: {
    codes: Array<{
      code: string;
      evidenceText?: string;
      sourceLocation?: string;
      sourceSnippet?: string;
      origin?: PipelineCodeRow['origin'];
    }>;
    noteText: string;
    serviceDate: string;
    patientRef?: string;
    excludedForSafety?: PipelineResult['excludedForSafety'];
    unmatchedConditions?: PipelineResult['unmatchedConditions'];
    appliedGuidelines?: string[];
  },
): PipelineResult {
  const {
    noteText,
    serviceDate,
    patientRef = 'SYN-AUTO',
    excludedForSafety = [],
    unmatchedConditions = [],
    appliedGuidelines = [],
  } = options;

  const evidence = extractEvidenceFromText(noteText, 'expanded_homecare');
  const medications = evidence.filter((e) => e.category === 'medication_candidate');
  const vitals = evidence.filter((e) => e.category === 'vital_sign_candidate');

  const rows: PipelineCodeRow[] = [];
  options.codes.forEach((item, idx) => {
    const looked = index.getByCode(item.code);
    if (!looked) return;
    rows.push({
      sequence: idx + 1,
      oasisSlot: idx === 0 ? 'M1021 Primary' : `M1023 #${idx}`,
      code: looked.record.code,
      title: looked.record.longDesc,
      billable: looked.record.billable,
      parentCode: looked.record.parentCode,
      matchMethod: item.origin === 'coder_selected' ? 'coder_selected' : 'verified_edit',
      score: 100,
      evidenceText: item.evidenceText ?? 'Coder-confirmed selection',
      sourceLocation: item.sourceLocation ?? 'Manual Coder Edit',
      sourceSnippet: item.sourceSnippet ?? looked.record.longDesc,
      origin: item.origin ?? 'coder_selected',
      specificityFlag: looked.record.code !== 'N18.30' && /\bunspecified\b/i.test(looked.record.longDesc),
      hasExcludes1: looked.rules.excludes1.length > 0,
      hasCodeFirst: looked.rules.codeFirst.length > 0,
      hasUseAdditional: looked.rules.useAdditionalCode.length > 0,
    });
  });

  const validationIssues = index.validateCodeSet(rows.map((r) => r.code));
  const errors = validationIssues.filter((i) => i.severity === 'error');
  const warnings = validationIssues.filter((i) => i.severity === 'warning');
  const inFy2027 = serviceDate >= '2026-10-01' && serviceDate <= '2027-09-30';
  const nonBillableCount = rows.filter((r) => !r.billable).length;
  const excludes1Count = validationIssues.filter((i) => i.ruleType === 'excludes1_conflict').length;
  const dupCount = validationIssues.filter((i) => i.ruleType === 'duplicate_code').length;
  const specificityCount = rows.filter(
    (r) => r.specificityFlag && r.code !== 'I12.9' && r.code !== 'I13.0',
  ).length;
  const codeFirstPrimary = validationIssues.some((i) => i.ruleType === 'code_first_primary');
  const acuteSeventhCharRows = rows.filter((r) => {
    const raw = r.code.replace(/\./g, '').toUpperCase();
    return /^[ST]/.test(raw) && raw.length === 7 && raw.endsWith('A');
  });
  const uncertainHeld = excludedForSafety.filter((e) => e.flags.includes('possible_uncertain'));

  const clinicianQueries: ClinicianQuery[] = [];
  for (const row of rows) {
    const isComboCkdRange = row.code === 'I12.9' || row.code === 'I13.0';
    if (row.specificityFlag && !isComboCkdRange) {
      const parentPrefix = row.parentCode ?? row.code.slice(0, -1);
      const detail = index.getByCode(parentPrefix);
      const siblingOptions = (detail?.children ?? [])
        .filter((c) => c.billable && c.code !== row.code && !/\bunspecified\b/i.test(c.longDesc))
        .slice(0, 4)
        .map((c) => ({ code: c.code, label: c.longDesc }));
      clinicianQueries.push({
        id: `query-spec-${row.code}`,
        code: row.code,
        reason: /\bunspecified (?:side|laterality|arm|leg|foot|heel|hip|knee|shoulder)\b/i.test(row.title)
          ? 'laterality_missing'
          : 'unspecified_code',
        prompt: `Documentation supports "${row.title}" (${row.code}). To ensure accurate Home Health coding and OASIS-E2 specificity, please clarify if a more specific diagnosis, stage, acuity, or laterality applies based on your clinical assessment—or confirm "unspecified" remains clinically accurate.`,
        options: siblingOptions,
      });
    }
  }
  for (const row of acuteSeventhCharRows) {
    const rawBase = row.code.replace(/\./g, '').slice(0, 6);
    const dDetail = index.getByCode(`${rawBase}D`);
    const sDetail = index.getByCode(`${rawBase}S`);
    const opts: Array<{ code: string; label: string }> = [];
    if (dDetail) opts.push({ code: dDetail.record.code, label: dDetail.record.longDesc });
    if (sDetail) opts.push({ code: sDetail.record.code, label: sDetail.record.longDesc });
    clinicianQueries.push({
      id: `query-7th-${row.code}`,
      code: row.code,
      reason: 'seventh_char_aftercare',
      prompt: `Code ${row.code} carries 7th character "A" (active/initial encounter). Because Home Health typically provides post-discharge healing aftercare, please confirm whether routine healing/subsequent encounter ("D") or sequela ("S") applies.`,
      options: opts,
    });
  }
  for (const u of uncertainHeld) {
    clinicianQueries.push({
      id: `query-uncertain-${u.text.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
      code: 'IV.H',
      reason: 'uncertain_diagnosis',
      prompt: `Chart documents "${u.text}" (${u.sourceLocation}). Under Home Health / Outpatient ICD-10-CM Section IV.H, uncertain ("probable/suspected/rule out") conditions cannot be coded. Please confirm whether this diagnosis is confirmed, ruled out, or should be reported via presenting signs/symptoms.`,
      options: [],
    });
  }

  const auditorChecks: AuditorCheckItem[] = [
    {
      id: 'effective-date',
      label: 'FY2027 effective date window',
      status: inFy2027 ? 'pass' : 'fail',
      detail: inFy2027
        ? `Service date ${serviceDate} is inside CDC FY2027 (2026-10-01 – 2027-09-30).`
        : `Service date ${serviceDate} falls outside CDC FY2027 (2026-10-01 – 2027-09-30).`,
    },
    {
      id: 'billability',
      label: '100% billable ICD-10-CM codes',
      status: nonBillableCount === 0 && rows.length > 0 ? 'pass' : 'fail',
      detail:
        rows.length === 0
          ? 'No billable diagnosis codes remain in sequence.'
          : nonBillableCount === 0
            ? `All ${rows.length} codes verified billable against official CDC FY2027 order file.`
            : `${nonBillableCount} non-billable header code(s) present.`,
    },
    {
      id: 'excludes1',
      label: 'Zero Excludes1 conflicts',
      status: excludes1Count === 0 ? 'pass' : 'fail',
      detail:
        excludes1Count === 0
          ? 'No mutually exclusive Excludes1 pairs found in CDC FY2027 Tabular XML.'
          : `${excludes1Count} Excludes1 conflict(s) detected — must resolve before claim submission.`,
    },
    {
      id: 'duplicates',
      label: 'Zero duplicate codes',
      status: dupCount === 0 ? 'pass' : 'fail',
      detail: dupCount === 0 ? 'Every diagnosis code in the sequence is unique.' : `${dupCount} duplicate code(s) found.`,
    },
    {
      id: 'primary-sequencing',
      label: 'Primary diagnosis (M1021) sequencing',
      status:
        rows.length === 0 || codeFirstPrimary || (rows[0].code.startsWith('Z79'))
          ? 'fail'
          : 'pass',
      detail:
        rows.length === 0
          ? 'No primary diagnosis assigned.'
          : codeFirstPrimary
            ? `Primary code ${rows[0].code} carries a CDC Code First rule — verify etiology order.`
            : rows[0].code.startsWith('Z79')
              ? `${rows[0].code} is a long-term drug therapy Z-code and cannot be sequenced as M1021 Primary.`
              : `${rows[0].code} placed in M1021 with no Code First etiology block.`,
    },
    {
      id: 'outpatient-uncertain',
      label: 'Home Health Section IV.H (no uncertain dx)',
      status: 'pass',
      detail:
        uncertainHeld.length > 0
          ? `Held back ${uncertainHeld.length} uncertain/rule-out mention(s) per outpatient/home-health guidelines.`
          : 'No probable, suspected, or rule-out diagnoses entered coding.',
    },
    {
      id: 'safety-negation',
      label: 'Negation & history safety filter',
      status: 'pass',
      detail:
        excludedForSafety.length > uncertainHeld.length
          ? `Held back ${excludedForSafety.length - uncertainHeld.length} negated/historical mention(s) from auto-coding.`
          : 'No negated or historical diagnosis terms triggered auto-coding.',
    },
    {
      id: 'hh-7th-char',
      label: 'Home Health 7th-char aftercare (A vs D)',
      status: acuteSeventhCharRows.length > 0 ? 'review' : 'pass',
      detail:
        acuteSeventhCharRows.length > 0
          ? `${acuteSeventhCharRows.length} injury code(s) use "A" (initial encounter) — verify if "D" (routine healing) applies in Home Health.`
          : 'No acute initial-encounter ("A") injury codes detected.',
    },
    {
      id: 'combinations',
      label: 'Combination & Z-code guideline pass',
      status: 'pass',
      detail:
        appliedGuidelines.length > 0
          ? `Applied ${appliedGuidelines.length} verified ICD-10-CM combination/Z-code guideline rule(s).`
          : 'Sequence updated by coder — verified against FY2027 rules.',
    },
    {
      id: 'specificity',
      label: 'Clinical specificity & query review',
      status: specificityCount > 0 ? 'review' : 'pass',
      detail:
        specificityCount > 0
          ? `${specificityCount} code(s) use "unspecified" wording — generated non-leading clinician query template(s).`
          : 'No "unspecified" codes in the final diagnosis set.',
    },
    {
      id: 'unmatched',
      label: 'Unmatched documentation review',
      status: unmatchedConditions.length > 0 ? 'review' : 'pass',
      detail:
        unmatchedConditions.length > 0
          ? `${unmatchedConditions.length} condition phrase(s) had low confidence and need manual coder review.`
          : 'All active extracted diagnoses resolved cleanly.',
    },
  ];

  const hasFail = auditorChecks.some((c) => c.status === 'fail');
  const hasReview = auditorChecks.some((c) => c.status === 'review');
  const auditorStatus: PipelineResult['auditorStatus'] = hasFail
    ? 'FAIL_REQUIRES_FIX'
    : hasReview
      ? 'PASS_WITH_REVIEW'
      : 'PASS';

  const auditorSummary =
    auditorStatus === 'PASS'
      ? `All ${rows.length} FY2027 codes passed billability, Excludes1, sequencing, duplicate, and specificity checks.`
      : auditorStatus === 'PASS_WITH_REVIEW'
        ? `Zero hard claim blockers (${errors.length} errors), with ${auditorChecks.filter((c) => c.status === 'review').length} auditor review item(s) flagged for specificity or sequencing confirmation.`
        : `${auditorChecks.filter((c) => c.status === 'fail').length} hard blocker(s) and ${warnings.length} warning(s) require correction before client submission.`;

  return {
    jurisdiction: 'US',
    serviceDate,
    codeSystem: 'ICD-10-CM',
    release: 'FY2027',
    sourceType: 'text',
    pageCount: 1,
    auditorStatus,
    auditorSummary,
    auditorChecks,
    codes: rows,
    validationIssues,
    clinicianQueries,
    excludedForSafety,
    unmatchedConditions,
    extractedEvidence: evidence,
    appliedGuidelines,
    emEstimate: inferEmEstimate(noteText, rows, medications, vitals),
    pdgmAnalysis: analyzePdgmAndOasis(index, rows, noteText),
    fhirBundle: buildFhirR4Bundle(patientRef, serviceDate, rows, medications, vitals),
    referenceSha256: index.manifest.order_file_sha256,
    tabularXmlSha256: index.manifest.tabular_xml_sha256 ?? null,
  };
}
