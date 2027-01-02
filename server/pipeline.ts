import { Icd10CmIndexCore, type TabularValidationIssue } from './icdIndexCore.ts';
import { extractMedicationAndOasisEvidence, type ExtractedEvidence } from './extractor.ts';
import { runClinicalRules, type ExcludedFinding } from './clinicalRules.ts';
import {
  classifyPdgmGroup,
  sequenceAndBuildPdgm,
  type CodedDiagnosis,
  type PdgmAnalysis,
} from './pdgmEngine.ts';

export interface ClinicianQuery {
  id: string;
  code: string;
  priority: 'high' | 'medium';
  title: string;
  prompt: string;
  sourceQuote: string;
}

export interface PipelineResponse {
  jurisdiction: 'US' | 'IN';
  serviceDate: string;
  codeSystem: string;
  release: string;
  sourceType: 'text' | 'pdf' | 'ocr';
  pageCount: number;
  codes: CodedDiagnosis[];
  excludedForSafety: ExcludedFinding[];
  clinicianQueries: ClinicianQuery[];
  tabularValidationIssues: TabularValidationIssue[];
  oasisCues: ExtractedEvidence[];
  oasisReadinessScore: number;
  pdgmAnalysis: PdgmAnalysis;
  auditorStatus: 'ready' | 'review_queries' | 'india_isolation';
  auditorSummary: string;
  fhirBundle: Record<string, unknown>;
}

function makeUuid(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `id-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;
}

function buildFhirR4Bundle(
  patientRef: string,
  serviceDate: string,
  codes: CodedDiagnosis[],
): Record<string, unknown> {
  const patientId = makeUuid();
  const entries: Array<Record<string, unknown>> = [
    {
      fullUrl: `urn:uuid:${patientId}`,
      resource: {
        resourceType: 'Patient',
        id: patientId,
        identifier: [{ system: 'urn:homecare:synthetic', value: patientRef }],
      },
    },
  ];

  for (const c of codes) {
    const condId = makeUuid();
    entries.push({
      fullUrl: `urn:uuid:${condId}`,
      resource: {
        resourceType: 'Condition',
        id: condId,
        clinicalStatus: {
          coding: [
            {
              system: 'http://terminology.hl7.org/CodeSystem/condition-clinical',
              code: 'active',
            },
          ],
        },
        category: [
          {
            text: c.role,
          },
        ],
        code: {
          coding: [
            {
              system: 'http://hl7.org/fhir/sid/icd-10-cm',
              version: 'FY2027',
              code: c.code,
              display: c.description,
            },
          ],
          text: c.description,
        },
        subject: { reference: `urn:uuid:${patientId}` },
        recordedDate: serviceDate,
      },
    });
  }

  return {
    resourceType: 'Bundle',
    id: makeUuid(),
    type: 'collection',
    timestamp: new Date().toISOString(),
    entry: entries,
  };
}

export function runFullCodingPipeline(
  index: Icd10CmIndexCore,
  options: {
    noteText: string;
    jurisdiction: 'US' | 'IN';
    serviceDate: string;
    patientRef?: string;
    sourceType?: 'text' | 'pdf' | 'ocr';
    pageCount?: number;
  },
): PipelineResponse {
  const {
    noteText,
    jurisdiction,
    serviceDate,
    patientRef = 'SYN-CHART',
    sourceType = 'text',
    pageCount = 1,
  } = options;

  // Strict India isolation — never assign US ICD-10-CM codes to India jurisdiction
  if (jurisdiction === 'IN') {
    const medRes = extractMedicationAndOasisEvidence(noteText);
    return {
      jurisdiction: 'IN',
      serviceDate,
      codeSystem: 'WHO ICD-11 MMS v2.6 (India)',
      release: '2026-01 / API v2.6',
      sourceType,
      pageCount,
      codes: [],
      excludedForSafety: [],
      clinicianQueries: [],
      tabularValidationIssues: [],
      oasisCues: medRes.oasisCues,
      oasisReadinessScore: medRes.oasisReadinessScore,
      pdgmAnalysis: {
        primaryCode: null,
        clinicalGroup: 'US PDGM disabled for India jurisdiction',
        comorbidityTier: 'None',
        sequencingRationale: 'US ICD-10-CM billing codes are strictly isolated from India (WHO ICD-11) workflows.',
        questionableEncounterWarning: false,
        comorbidityInteractions: [],
      },
      auditorStatus: 'india_isolation',
      auditorSummary: 'India mode active — US ICD-10-CM codes are withheld. Configure WHO ICD-11 credentials in Settings → Secrets for live MMS lookups.',
      fhirBundle: buildFhirR4Bundle(patientRef, serviceDate, []),
    };
  }

  const ruleOut = runClinicalRules(noteText);
  const medRes = extractMedicationAndOasisEvidence(noteText);

  const verifiedCodes: CodedDiagnosis[] = [];
  const seen = new Set<string>();

  for (const f of ruleOut.findings) {
    const rec = index.getByCode(f.code);
    if (!rec || !rec.billable) continue;
    if (seen.has(rec.code)) continue;
    seen.add(rec.code);

    const siblings = index.getMoreSpecificSiblings(rec.code).slice(0, 4);
    verifiedCodes.push({
      code: rec.code,
      description: rec.longDesc,
      shortDescription: rec.shortDesc,
      billable: rec.billable,
      role: 'M1023 Secondary',
      method: f.method,
      confidence: f.confidence,
      chapter: rec.chapter,
      sourceLocation: f.sourceLocation,
      verbatimQuote: f.verbatimQuote,
      rationale: f.rationale,
      pdgmGroup: classifyPdgmGroup(rec.code),
      queryHint: f.queryHint,
      moreSpecificOptions: siblings.map((s) => ({ code: s.code, shortDesc: s.shortDesc })),
    });
  }

  for (const m of medRes.medications) {
    const rec = index.getByCode(m.zCode);
    if (!rec || !rec.billable || seen.has(rec.code)) continue;
    seen.add(rec.code);
    verifiedCodes.push({
      code: rec.code,
      description: rec.longDesc,
      shortDescription: rec.shortDesc,
      billable: rec.billable,
      role: 'M1023 Secondary',
      method: 'medication_rule',
      confidence: 95,
      chapter: rec.chapter,
      sourceLocation: m.sourceLocation,
      verbatimQuote: m.verbatimQuote,
      rationale: `Active medication/therapy evidence (${m.text}) supports reporting ${rec.code}.`,
      pdgmGroup: classifyPdgmGroup(rec.code),
    });
  }

  const { sequenced, pdgm } = sequenceAndBuildPdgm(verifiedCodes, noteText);

  const clinicianQueries: ClinicianQuery[] = sequenced
    .filter((c) => Boolean(c.queryHint))
    .map((c, idx) => ({
      id: `q-${idx + 1}-${c.code}`,
      code: c.code,
      priority: c.role === 'M1021 Primary' || c.code.startsWith('L89') || c.code.startsWith('I50') ? 'high' : 'medium',
      title: `Clarify specificity for ${c.code}`,
      prompt: c.queryHint ?? '',
      sourceQuote: c.verbatimQuote,
    }));

  const tabularValidationIssues = index.validateCodeSet(sequenced.map((c) => c.code));
  const hasExcludes1 = tabularValidationIssues.some((v) => v.severity === 'error');

  const auditorStatus: PipelineResponse['auditorStatus'] =
    clinicianQueries.length > 0 || hasExcludes1 ? 'review_queries' : 'ready';

  const auditorSummary =
    sequenced.length === 0
      ? 'No active FY2027 billable diagnoses were matched from the note. Try adding explicit Assessment diagnoses or run AI Evidence Verification.'
      : hasExcludes1
        ? `Excludes1 conflict detected in verified code set — review Tabular Rules before sign-off.`
        : clinicianQueries.length > 0
          ? `Verified ${sequenced.length} billable FY2027 code${sequenced.length === 1 ? '' : 's'} with ${clinicianQueries.length} specificity quer${clinicianQueries.length === 1 ? 'y' : 'ies'} recommended before sign-off.`
          : `All ${sequenced.length} billable FY2027 code${sequenced.length === 1 ? '' : 's'} verified against the official CDC reference with zero open specificity queries.`;

  return {
    jurisdiction: 'US',
    serviceDate,
    codeSystem: 'ICD-10-CM',
    release: 'FY2027',
    sourceType,
    pageCount,
    codes: sequenced,
    excludedForSafety: ruleOut.excluded,
    clinicianQueries,
    tabularValidationIssues,
    oasisCues: medRes.oasisCues,
    oasisReadinessScore: medRes.oasisReadinessScore,
    pdgmAnalysis: pdgm,
    auditorStatus,
    auditorSummary,
    fhirBundle: buildFhirR4Bundle(patientRef, serviceDate, sequenced),
  };
}
