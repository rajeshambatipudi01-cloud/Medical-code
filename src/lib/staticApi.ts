import { Icd10CmIndexCore } from '../../server/icdIndexCore.ts';
import type { IcdManifest, RawRuleEntry, CodeMatch, Icd10CmIndex } from '../../server/icdIndex.ts';
import { extractEvidenceFromText } from '../../server/extractor.ts';
import { calculateOfficeOutpatientEm } from '../../server/emCalculator.ts';
import type { EmInput } from '../../server/emCalculator.ts';
import { analyzeCombinationAndCompanionHints } from '../../server/combinationRules.ts';
import { extractTextFromPdfBase64, runFullCodingPipeline, recheckEditedCodeSet } from '../../server/pipeline.ts';
import { runBenchmarkSuite } from '../../server/benchmark.ts';
import type { BenchmarkCaseSpec } from '../../server/benchmark.ts';

const US_EFFECTIVE_FROM = '2026-10-01';
const US_EFFECTIVE_TO = '2027-09-30';
const INDIA_STATIC_NOTE =
  'WHO ICD-11 requires a backend server (Termux, Docker, or Cloud Run) to keep OAuth2 credentials private. US ICD-10-CM codes are strictly isolated and never substituted for India.';

let indexPromise: Promise<Icd10CmIndexCore> | null = null;

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function getIndiaStatus() {
  return {
    configured: false,
    mode: 'unconfigured',
    releaseId: '2026-01',
    endpoint: null,
    note: INDIA_STATIC_NOTE,
  };
}

export function loadStaticIcdIndex(): Promise<Icd10CmIndexCore> {
  if (!indexPromise) {
    indexPromise = (async () => {
      const [manifestRes, rulesRes, tsvRes] = await Promise.all([
        fetch('./data/icd10cm-fy2027-manifest.json'),
        fetch('./data/icd10cm-fy2027-rules.json'),
        fetch('./data/icd10cm-fy2027.tsv'),
      ]);
      if (!manifestRes.ok || !tsvRes.ok) {
        throw new Error('Could not load bundled FY2027 ICD-10-CM data files.');
      }
      const manifest = (await manifestRes.json()) as IcdManifest;
      const rules = rulesRes.ok ? ((await rulesRes.json()) as Record<string, RawRuleEntry>) : null;
      const tsvText = await tsvRes.text();
      return new Icd10CmIndexCore(manifest, tsvText, rules);
    })().catch((err) => {
      indexPromise = null;
      throw err;
    });
  }
  return indexPromise;
}

function buildBlockedIndiaPipeline(noteText: string, serviceDate: string, sourceType: 'text' | 'pdf', pageCount: number) {
  return {
    jurisdiction: 'IN' as const,
    serviceDate,
    codeSystem: 'ICD-11 MMS',
    release: 'WHO 2026-01 (server required)',
    sourceType,
    pageCount,
    auditorStatus: 'BLOCKED' as const,
    auditorSummary: INDIA_STATIC_NOTE,
    auditorChecks: [
      {
        id: 'jurisdiction-isolation',
        label: 'Jurisdiction isolation (IN vs US)',
        status: 'fail' as const,
        detail: INDIA_STATIC_NOTE,
      },
    ],
    codes: [],
    validationIssues: [],
    clinicianQueries: [],
    excludedForSafety: [],
    unmatchedConditions: [],
    extractedEvidence: extractEvidenceFromText(noteText, 'expanded_homecare'),
    appliedGuidelines: [],
    emEstimate: null,
    pdgmAnalysis: null,
    fhirBundle: null,
    referenceSha256: null,
    tabularXmlSha256: null,
    extracted_text: noteText,
  };
}

interface ReviewInput {
  id: string;
  category: string;
  original_text: string;
  reviewed_text?: string;
  decision: 'approved' | 'edited' | 'rejected' | 'pending';
  selected_code?: string;
  source_location?: string;
  source_snippet?: string;
  context_flags?: string[];
  rationale?: string;
}

interface GateConfig {
  codingEnabled: boolean;
  validationMode: 'strict_exact' | 'token_assisted';
  enforceEffectiveDate: boolean;
  includeHeaders: boolean;
  indiaProfileValidated: boolean;
  allowUnreviewed: boolean;
}

function parseJsonBody(init?: RequestInit): Record<string, unknown> {
  if (!init?.body || typeof init.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function handleStaticApi(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(rawUrl, window.location.origin);
  const path = parsed.pathname;
  const method = (init.method ?? 'GET').toUpperCase();

  try {
    // Non-index routes first
    if (path === '/api/india/status') return jsonResponse(getIndiaStatus());
    if (path === '/api/india/health') {
      return jsonResponse({ ok: false, mode: 'unconfigured', message: INDIA_STATIC_NOTE }, 503);
    }
    if (path === '/api/india/search' || path === '/api/india/autocode' || path === '/api/india/codeinfo') {
      return jsonResponse({ error: INDIA_STATIC_NOTE }, 503);
    }
    if (path === '/api/em/calculate' && method === 'POST') {
      const body = parseJsonBody(init);
      return jsonResponse(calculateOfficeOutpatientEm(body as unknown as EmInput));
    }
    if (path === '/api/extract' && method === 'POST') {
      const body = parseJsonBody(init);
      if (typeof body.text !== 'string' || !body.text.trim()) {
        return jsonResponse({ error: 'Clinical note text is required.' }, 400);
      }
      const mode = body.mode === 'legacy_8_term' ? 'legacy_8_term' : 'expanded_homecare';
      const evidence = extractEvidenceFromText(body.text, mode);
      return jsonResponse({
        mode,
        evidence_count: evidence.length,
        condition_count: evidence.filter((e) => e.category === 'condition_candidate').length,
        evidence,
      });
    }
    if (path === '/api/extract-pdf' && method === 'POST') {
      const body = parseJsonBody(init);
      if (typeof body.base64 !== 'string' || !body.base64.trim()) {
        return jsonResponse({ error: 'PDF content is required.' }, 400);
      }
      const { text, pageCount } = await extractTextFromPdfBase64(body.base64);
      return jsonResponse({
        fileName: typeof body.fileName === 'string' ? body.fileName : 'document.pdf',
        pageCount,
        charCount: text.length,
        text,
      });
    }

    // Load browser-local FY2027 index for all coding endpoints
    const icdIndex = (await loadStaticIcdIndex()) as unknown as Icd10CmIndex;

    if (path === '/api/manifest') {
      const who = getIndiaStatus();
      return jsonResponse({
        us: {
          ...icdIndex.manifest,
          assessment_standard: 'OASIS-E2',
          assessment_effective_from: '2026-04-01',
        },
        india: {
          jurisdiction: 'IN',
          code_system: 'ICD-11 MMS',
          release: `Server required (target ${who.releaseId})`,
          configured: false,
          endpoint: null,
          effective_from: null,
          effective_to: null,
          national_profile_validated: false,
          note: who.note,
        },
      });
    }

    if (path === '/api/codes/search') {
      const q = parsed.searchParams.get('q') ?? '';
      const billableOnly = parsed.searchParams.get('billableOnly') === 'true';
      const headersOnly = parsed.searchParams.get('headersOnly') === 'true';
      const limit = Math.min(Math.max(Number(parsed.searchParams.get('limit') ?? 40) || 40, 1), 100);
      const hits = icdIndex.search(q, { billableOnly, headersOnly, limit });
      return jsonResponse({
        query: q,
        total_indexed: icdIndex.records.length,
        count: hits.length,
        results: hits.map((r) => ({
          code: r.code,
          rawCode: r.rawCode,
          billable: r.billable,
          shortDesc: r.shortDesc,
          longDesc: r.longDesc,
          parentCode: r.parentCode,
        })),
      });
    }

    if (path.startsWith('/api/codes/')) {
      const codeParam = decodeURIComponent(path.slice('/api/codes/'.length));
      const detail = icdIndex.getByCode(codeParam);
      if (!detail) {
        return jsonResponse({ error: `Code ${codeParam} not found in FY2027 ICD-10-CM.` }, 404);
      }
      return jsonResponse({
        code: detail.record.code,
        rawCode: detail.record.rawCode,
        billable: detail.record.billable,
        shortDesc: detail.record.shortDesc,
        longDesc: detail.record.longDesc,
        parent: detail.parent
          ? {
              code: detail.parent.code,
              longDesc: detail.parent.longDesc,
              billable: detail.parent.billable,
            }
          : null,
        children: detail.children.map((c) => ({
          code: c.code,
          longDesc: c.longDesc,
          shortDesc: c.shortDesc,
          billable: c.billable,
        })),
        rules: detail.rules,
      });
    }

    if (path === '/api/pipeline/run' && method === 'POST') {
      const body = parseJsonBody(init);
      let noteText = typeof body.note_text === 'string' ? body.note_text : '';
      let sourceType: 'text' | 'pdf' = 'text';
      let pageCount = 1;
      if (typeof body.pdf_base64 === 'string' && body.pdf_base64.trim()) {
        const extracted = await extractTextFromPdfBase64(body.pdf_base64);
        noteText = extracted.text;
        sourceType = 'pdf';
        pageCount = extracted.pageCount;
      }
      if (!noteText.trim()) {
        return jsonResponse({ error: 'Provide clinical note text or upload a text-selectable PDF.' }, 400);
      }
      const serviceDate = typeof body.service_date === 'string' ? body.service_date : '2027-01-01';
      const patientRef =
        typeof body.patient_ref === 'string' && body.patient_ref.trim() ? body.patient_ref.trim() : 'SYN-AUTO';
      if (body.jurisdiction === 'IN') {
        return jsonResponse(buildBlockedIndiaPipeline(noteText, serviceDate, sourceType, pageCount));
      }
      const result = runFullCodingPipeline(icdIndex, {
        noteText,
        jurisdiction: 'US',
        serviceDate,
        patientRef,
        sourceType,
        pageCount,
      });
      return jsonResponse({ ...result, extracted_text: noteText });
    }

    if (path === '/api/pipeline/recheck' && method === 'POST') {
      const body = parseJsonBody(init);
      const codes = Array.isArray(body.codes)
        ? (body.codes as Array<{
            code: string;
            evidenceText?: string;
            sourceLocation?: string;
            sourceSnippet?: string;
            origin?: 'extracted' | 'combination_rule' | 'companion_z_code' | 'coder_selected';
          }>)
        : [];
      const noteText = typeof body.note_text === 'string' ? body.note_text : '';
      const result = recheckEditedCodeSet(icdIndex, {
        codes,
        noteText,
        serviceDate: typeof body.service_date === 'string' ? body.service_date : '2027-01-01',
        patientRef:
          typeof body.patient_ref === 'string' && body.patient_ref.trim() ? body.patient_ref.trim() : 'SYN-AUTO',
        excludedForSafety: Array.isArray(body.excluded_for_safety)
          ? (body.excluded_for_safety as Array<{
              text: string;
              flags: string[];
              sourceLocation: string;
              sourceSnippet: string;
            }>)
          : [],
        unmatchedConditions: Array.isArray(body.unmatched_conditions)
          ? (body.unmatched_conditions as Array<{
              text: string;
              sourceLocation: string;
              suggestions: Array<{ code: string; title: string; score: number }>;
            }>)
          : [],
        appliedGuidelines: Array.isArray(body.applied_guidelines) ? (body.applied_guidelines as string[]) : [],
      });
      return jsonResponse({ ...result, extracted_text: noteText });
    }

    if (path === '/api/benchmark/run' && method === 'POST') {
      const body = parseJsonBody(init);
      const custom = Array.isArray(body.custom_cases) ? (body.custom_cases as BenchmarkCaseSpec[]).slice(0, 20) : [];
      return jsonResponse(runBenchmarkSuite(icdIndex, custom));
    }

    if (path === '/api/coding/validate' && method === 'POST') {
      const body = parseJsonBody(init);
      const codes = Array.isArray(body.codes) ? body.codes.filter((c): c is string => typeof c === 'string') : [];
      const noteText = typeof body.note_text === 'string' ? body.note_text : '';
      const issues = icdIndex.validateCodeSet(codes);
      const combinationHints = analyzeCombinationAndCompanionHints(icdIndex, codes, noteText);
      return jsonResponse({
        codes,
        error_count: issues.filter((i) => i.severity === 'error').length,
        warning_count: issues.filter((i) => i.severity === 'warning').length,
        info_count: issues.filter((i) => i.severity === 'info').length,
        issues,
        combination_hints: combinationHints,
      });
    }

    if (path === '/api/coding/batch-audit' && method === 'POST') {
      const body = parseJsonBody(init);
      const tokens = Array.isArray(body.raw_codes)
        ? (body.raw_codes as string[])
        : typeof body.raw_codes === 'string'
          ? body.raw_codes.split(/[\s,;\n\r]+/)
          : [];
      const cleaned = tokens
        .map((t) => String(t).trim().toUpperCase())
        .filter((t) => t.length >= 2 && t.length <= 10)
        .slice(0, 150);

      const rows = cleaned.map((token, idx) => {
        const detail = icdIndex.getByCode(token);
        if (!detail) {
          return {
            sequence: idx + 1,
            input: token,
            code: token,
            found: false,
            billable: false,
            description: 'Not found in official CDC FY2027 ICD-10-CM order file',
            parentCode: null,
            childSuggestions: [] as Array<{ code: string; longDesc: string }>,
            hasExcludes1: false,
            hasCodeFirst: false,
            hasUseAdditional: false,
          };
        }
        return {
          sequence: idx + 1,
          input: token,
          code: detail.record.code,
          found: true,
          billable: detail.record.billable,
          description: detail.record.longDesc,
          parentCode: detail.record.parentCode,
          childSuggestions: detail.children
            .filter((c) => c.billable)
            .slice(0, 5)
            .map((c) => ({ code: c.code, longDesc: c.longDesc })),
          hasExcludes1: detail.rules.excludes1.length > 0,
          hasCodeFirst: detail.rules.codeFirst.length > 0,
          hasUseAdditional: detail.rules.useAdditionalCode.length > 0,
        };
      });

      const validCodes = rows.filter((r) => r.found).map((r) => r.code);
      return jsonResponse({
        total_submitted: cleaned.length,
        valid_found: rows.filter((r) => r.found).length,
        billable_count: rows.filter((r) => r.billable).length,
        header_count: rows.filter((r) => r.found && !r.billable).length,
        not_found_count: rows.filter((r) => !r.found).length,
        rows,
        issues: icdIndex.validateCodeSet(validCodes),
        combination_hints: analyzeCombinationAndCompanionHints(icdIndex, validCodes, ''),
        reference_sha256: icdIndex.manifest.order_file_sha256,
      });
    }

    if (path === '/api/coding/evaluate' && method === 'POST') {
      const body = parseJsonBody(init);
      const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
      const serviceDate = typeof body.service_date === 'string' ? body.service_date : '2027-01-01';
      const noteText = typeof body.note_text === 'string' ? body.note_text : '';
      const reviews = Array.isArray(body.reviews) ? (body.reviews as ReviewInput[]) : [];
      const rawGates = (body.gates ?? {}) as Partial<GateConfig>;
      const gates: GateConfig = {
        codingEnabled: rawGates.codingEnabled ?? true,
        validationMode: rawGates.validationMode === 'strict_exact' ? 'strict_exact' : 'token_assisted',
        enforceEffectiveDate: rawGates.enforceEffectiveDate ?? true,
        includeHeaders: rawGates.includeHeaders ?? false,
        indiaProfileValidated: rawGates.indiaProfileValidated ?? false,
        allowUnreviewed: rawGates.allowUnreviewed ?? false,
      };

      const blockedReasons: Array<{ gate: string; sourceRef: string; message: string }> = [];
      if (!gates.codingEnabled) {
        blockedReasons.push({
          gate: 'coding_enabled_lock',
          sourceRef: 'backend/app/models/reference_artifact.py',
          message: 'Artifact coding_enabled is locked to false (0).',
        });
      }
      if (jurisdiction === 'IN' && !gates.indiaProfileValidated) {
        blockedReasons.push({
          gate: 'india_national_profile',
          sourceRef: 'backend/app/services/jurisdiction_coding.py',
          message: INDIA_STATIC_NOTE,
        });
      }
      const dateInWindow = serviceDate >= US_EFFECTIVE_FROM && serviceDate <= US_EFFECTIVE_TO;
      if (jurisdiction === 'US' && gates.enforceEffectiveDate && !dateInWindow) {
        blockedReasons.push({
          gate: 'effective_date_window',
          sourceRef: 'backend/app/services/reference_sets.py',
          message: `Service date ${serviceDate} falls outside the FY2027 ICD-10-CM effective window (${US_EFFECTIVE_FROM} – ${US_EFFECTIVE_TO}).`,
        });
      }

      if (blockedReasons.length > 0) {
        return jsonResponse({
          jurisdiction,
          code_system: jurisdiction === 'US' ? 'ICD-10-CM' : 'ICD-11 MMS',
          reference_version: jurisdiction === 'US' ? 'FY2027' : 'unpinned',
          service_date: serviceDate,
          status: 'blocked_by_gate',
          coding_status: 'not_performed',
          blocked_reasons: blockedReasons,
          code_candidates: [],
          ambiguous_matches: [],
          unmatched_items: [],
          eligible_evidence_count: 0,
          reference_sha256: jurisdiction === 'US' ? icdIndex.manifest.order_file_sha256 : null,
        });
      }

      const eligible = reviews.filter((r) => {
        if (r.category !== 'condition_candidate') return false;
        if (r.decision === 'rejected') return false;
        if (gates.allowUnreviewed) return true;
        return r.decision === 'approved' || r.decision === 'edited';
      });

      if (jurisdiction === 'IN') {
        return jsonResponse({
          jurisdiction: 'IN',
          code_system: 'ICD-11 MMS',
          reference_version: 'Server required',
          service_date: serviceDate,
          status: 'reference_index_missing',
          coding_status: 'not_performed',
          blocked_reasons: [
            {
              gate: 'india_reference_missing',
              sourceRef: 'backend/app/services/who_icd_api.py',
              message: INDIA_STATIC_NOTE,
            },
          ],
          code_candidates: [],
          ambiguous_matches: [],
          unmatched_items: eligible.map((e) => ({
            evidence_id: e.id,
            phrase: e.reviewed_text || e.original_text,
            reason: INDIA_STATIC_NOTE,
          })),
          eligible_evidence_count: eligible.length,
          reference_sha256: null,
        });
      }

      const codeCandidates: Array<{
        evidence_id: string;
        evidence_text: string;
        code: string;
        title: string;
        billable: boolean;
        parentCode: string | null;
        score: number;
        matchMethod: string;
        source_location: string;
        source_snippet: string;
        context_flags: string[];
        requires_coder_confirmation: boolean;
      }> = [];
      const ambiguousMatches: Array<{ evidence_id: string; phrase: string; reason: string; options: CodeMatch[] }> = [];
      const unmatchedItems: Array<{ evidence_id: string; phrase: string; reason: string }> = [];

      for (const item of eligible) {
        const phrase = (item.reviewed_text || item.original_text || '').trim();
        if (!phrase) continue;
        if (item.selected_code) {
          const looked = icdIndex.getByCode(item.selected_code);
          if (looked) {
            codeCandidates.push({
              evidence_id: item.id,
              evidence_text: phrase,
              code: looked.record.code,
              title: looked.record.longDesc,
              billable: looked.record.billable,
              parentCode: looked.record.parentCode,
              score: 100,
              matchMethod: 'coder_selected',
              source_location: item.source_location ?? 'Unspecified',
              source_snippet: item.source_snippet ?? '',
              context_flags: item.context_flags ?? [],
              requires_coder_confirmation: true,
            });
            continue;
          }
        }
        if (gates.validationMode === 'strict_exact') {
          const exactHits = icdIndex.matchExactAlias(phrase, gates.includeHeaders);
          if (exactHits.length === 1) {
            const hit = exactHits[0];
            codeCandidates.push({
              evidence_id: item.id,
              evidence_text: phrase,
              code: hit.code,
              title: hit.title,
              billable: hit.billable,
              parentCode: hit.parentCode,
              score: 100,
              matchMethod: 'approved_exact_alias',
              source_location: item.source_location ?? 'Unspecified',
              source_snippet: item.source_snippet ?? '',
              context_flags: item.context_flags ?? [],
              requires_coder_confirmation: true,
            });
          } else if (exactHits.length > 1) {
            ambiguousMatches.push({
              evidence_id: item.id,
              phrase,
              reason: `Strict exact match returned ${exactHits.length} distinct records.`,
              options: exactHits.slice(0, 8),
            });
          } else {
            const near = icdIndex.matchTokenAssisted(phrase, gates.includeHeaders, 5);
            if (near.length > 0) {
              ambiguousMatches.push({
                evidence_id: item.id,
                phrase,
                reason: 'No exact string match in FY2027 descriptions (blocked under strict_exact mode).',
                options: near,
              });
            } else {
              unmatchedItems.push({ evidence_id: item.id, phrase, reason: 'No exact or partial match in FY2027 ICD-10-CM.' });
            }
          }
        } else {
          const hits = icdIndex.matchTokenAssisted(phrase, gates.includeHeaders, 8);
          if (hits.length === 0) {
            unmatchedItems.push({ evidence_id: item.id, phrase, reason: 'No matching FY2027 ICD-10-CM descriptions found.' });
          } else if (hits.length === 1 || hits[0].score === 100) {
            const hit = hits[0];
            codeCandidates.push({
              evidence_id: item.id,
              evidence_text: phrase,
              code: hit.code,
              title: hit.title,
              billable: hit.billable,
              parentCode: hit.parentCode,
              score: hit.score,
              matchMethod: hit.matchMethod,
              source_location: item.source_location ?? 'Unspecified',
              source_snippet: item.source_snippet ?? '',
              context_flags: item.context_flags ?? [],
              requires_coder_confirmation: true,
            });
          } else {
            const top = hits[0];
            if (top.score >= 70 && (hits[1]?.score ?? 0) <= top.score - 12) {
              codeCandidates.push({
                evidence_id: item.id,
                evidence_text: phrase,
                code: top.code,
                title: top.title,
                billable: top.billable,
                parentCode: top.parentCode,
                score: top.score,
                matchMethod: top.matchMethod,
                source_location: item.source_location ?? 'Unspecified',
                source_snippet: item.source_snippet ?? '',
                context_flags: item.context_flags ?? [],
                requires_coder_confirmation: true,
              });
            } else {
              ambiguousMatches.push({
                evidence_id: item.id,
                phrase,
                reason: `Multiple FY2027 codes match "${phrase}". Select the most specific billable diagnosis to lock it in.`,
                options: hits,
              });
            }
          }
        }
      }

      const candidateCodes = codeCandidates.map((c) => c.code);
      return jsonResponse({
        jurisdiction: 'US',
        code_system: 'ICD-10-CM',
        reference_version: 'FY2027',
        service_date: serviceDate,
        status:
          codeCandidates.length > 0
            ? 'candidates_found'
            : ambiguousMatches.length > 0
              ? 'coder_disambiguation_required'
              : 'no_validated_exact_match',
        coding_status: codeCandidates.length > 0 ? 'pending_coder_confirmation' : 'not_performed',
        blocked_reasons: [],
        code_candidates: codeCandidates,
        ambiguous_matches: ambiguousMatches,
        unmatched_items: unmatchedItems,
        validation_issues: icdIndex.validateCodeSet(candidateCodes),
        combination_hints: analyzeCombinationAndCompanionHints(icdIndex, candidateCodes, noteText),
        eligible_evidence_count: eligible.length,
        reference_sha256: icdIndex.manifest.order_file_sha256,
      });
    }

    return jsonResponse({ error: `Endpoint ${path} is not available in browser-local mode.` }, 404);
  } catch (err) {
    return jsonResponse({ error: err instanceof Error ? err.message : 'Browser engine error.' }, 422);
  }
}
