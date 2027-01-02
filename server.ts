import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { Icd10CmIndex } from './server/icdIndex.ts';
import type { CodeMatch } from './server/icdIndex.ts';
import { extractEvidenceFromText } from './server/extractor.ts';
import { analyzeClinicalDocumentWithAi } from './server/clinicalAi.ts';
import { calculateOfficeOutpatientEm } from './server/emCalculator.ts';
import type { EmInput } from './server/emCalculator.ts';
import { analyzeCombinationAndCompanionHints } from './server/combinationRules.ts';
import { extractTextFromPdfBase64, runFullCodingPipeline, recheckEditedCodeSet } from './server/pipeline.ts';
import { runBenchmarkSuite } from './server/benchmark.ts';
import type { BenchmarkCaseSpec } from './server/benchmark.ts';
import {
  getWhoIcd11Status,
  getWhoIcd11EctConfig,
  getWhoIcd11AccessToken,
  checkWhoIcd11Health,
  searchWhoIcd11Mms,
  autocodeWhoIcd11Mms,
  getWhoIcd11CodeInfo,
  runIndiaIcd11Pipeline,
} from './server/whoIcd11.ts';
import { securityHeaders, apiRateLimit, requireAuth, createAuthRouter } from './server/auth.ts';
import { resolveServerGateConfig } from './server/codingGate.ts';

const PORT = Number(process.env.PORT ?? 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const isProd = process.env.NODE_ENV === 'production' || !fs.existsSync(path.resolve(process.cwd(), 'node_modules/vite'));

console.log('Loading CDC FY2027 ICD-10-CM index...');
const startLoad = Date.now();
const icdIndex = new Icd10CmIndex(DATA_DIR);
console.log(
  `Loaded ${icdIndex.records.length.toLocaleString()} official FY2027 ICD-10-CM records (${icdIndex.manifest.billable_records.toLocaleString()} billable) in ${Date.now() - startLoad}ms`,
);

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

const US_EFFECTIVE_FROM = '2026-10-01';
const US_EFFECTIVE_TO = '2027-09-30';

async function start() {
  const app = express();
  app.disable('x-powered-by');
  const proxyHopsRaw = process.env.TRUST_PROXY ?? '0';
  const proxyHops = Number(proxyHopsRaw);
  if (!Number.isInteger(proxyHops) || proxyHops < 0 || proxyHops > 5) {
    throw new Error('TRUST_PROXY must be an integer between 0 and 5.');
  }
  app.set('trust proxy', proxyHops === 0 ? false : proxyHops);
  app.use(securityHeaders);
  app.use(express.json({ limit: '16mb' }));
  app.use('/api', apiRateLimit);
  app.use('/api/auth', createAuthRouter());
  // Gate all workbench data, coding, and WHO proxy routes behind server-verified Bearer sessions.
  app.use('/api', requireAuth);

  app.get('/api/manifest', (_req, res) => {
    const who = getWhoIcd11Status();
    res.json({
      us: {
        ...icdIndex.manifest,
        assessment_standard: 'OASIS-E2',
        assessment_effective_from: '2026-04-01',
      },
      india: {
        jurisdiction: 'IN',
        code_system: 'ICD-11 MMS',
        release: who.configured ? `WHO ${who.releaseId}` : `Unconfigured (target ${who.releaseId})`,
        configured: who.configured,
        endpoint: who.endpoint,
        effective_from: who.configured ? `${who.releaseId}-01` : null,
        effective_to: null,
        national_profile_validated: false,
        note: who.note,
      },
    });
  });

  app.get('/api/india/ect-config', (_req, res) => {
    const config = getWhoIcd11EctConfig();
    res.setHeader('Cache-Control', 'no-store');
    res.json(config);
  });

  app.get('/api/india/ect-token', async (_req, res) => {
    const config = getWhoIcd11EctConfig();
    if (!config.apiSecured || config.mode !== 'who_cloud') {
      res.status(409).json({ error: 'WHO cloud authentication is not active for this ECT configuration.' });
      return;
    }
    try {
      const token = await getWhoIcd11AccessToken();
      res.setHeader('Cache-Control', 'no-store');
      res.json({ token });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Could not obtain WHO access token.',
      });
    }
  });

  app.get('/api/india/status', (_req, res) => {
    res.json(getWhoIcd11Status());
  });

  app.get('/api/india/health', async (_req, res) => {
    const health = await checkWhoIcd11Health();
    res.status(health.ok ? 200 : health.mode === 'unconfigured' ? 503 : 502).json(health);
  });

  app.get('/api/india/search', async (req, res) => {
    const status = getWhoIcd11Status();
    if (!status.configured) {
      res.status(503).json({
        configured: false,
        releaseId: status.releaseId,
        error: status.note,
        results: [],
      });
      return;
    }
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    const limit = Math.min(Math.max(Number(req.query.limit ?? 15) || 15, 1), 30);
    if (!q) {
      res.json({ configured: true, releaseId: status.releaseId, results: [] });
      return;
    }
    try {
      const data = await searchWhoIcd11Mms(q, limit);
      res.json({ configured: true, ...data });
    } catch (err) {
      res.status(502).json({
        configured: true,
        releaseId: status.releaseId,
        error: err instanceof Error ? err.message : 'WHO ICD-11 MMS search failed.',
        results: [],
      });
    }
  });

  app.get('/api/india/autocode', async (req, res) => {
    if (!resolveServerGateConfig().codingEnabled) {
      res.status(423).json({
        status: 'blocked_by_gate',
        coding_status: 'not_performed',
        blocked_reasons: [{ gate: 'coding_enabled_lock', message: 'India coding remains disabled until the national profile and reference release are independently validated.' }],
      });
      return;
    }
    const status = getWhoIcd11Status();
    if (!status.configured) {
      res.status(503).json({
        configured: false,
        releaseId: status.releaseId,
        error: status.note,
      });
      return;
    }
    const text = typeof req.query.text === 'string' ? req.query.text.trim() : '';
    if (!text) {
      res.status(400).json({ configured: true, releaseId: status.releaseId, error: 'Provide clinical text to autocode.' });
      return;
    }
    try {
      const data = await autocodeWhoIcd11Mms(text);
      res.json({ configured: true, ...data });
    } catch (err) {
      res.status(502).json({
        configured: true,
        releaseId: status.releaseId,
        error: err instanceof Error ? err.message : 'WHO ICD-11 MMS autocode failed.',
      });
    }
  });

  app.get('/api/india/codeinfo', async (req, res) => {
    const status = getWhoIcd11Status();
    if (!status.configured) {
      res.status(503).json({
        configured: false,
        releaseId: status.releaseId,
        error: status.note,
      });
      return;
    }
    const code = typeof req.query.code === 'string' ? req.query.code.trim() : '';
    if (!code) {
      res.status(400).json({ configured: true, releaseId: status.releaseId, error: 'Provide an ICD-11 code to inspect.' });
      return;
    }
    try {
      const { status: httpStatus, result } = await getWhoIcd11CodeInfo(code);
      res.status(httpStatus).json({ configured: true, ...result });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'WHO ICD-11 MMS codeinfo lookup failed.';
      const isValidation = msg.startsWith('Invalid ICD-11 code format');
      res.status(isValidation ? 400 : 502).json({
        configured: true,
        releaseId: status.releaseId,
        error: msg,
      });
    }
  });

  app.get('/api/codes/search', (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const billableOnly = req.query.billableOnly === 'true';
    const headersOnly = req.query.headersOnly === 'true';
    const limit = Math.min(Math.max(Number(req.query.limit ?? 40) || 40, 1), 100);
    const hits = icdIndex.search(q, { billableOnly, headersOnly, limit });
    res.json({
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
  });

  app.get('/api/codes/:code', (req, res) => {
    const detail = icdIndex.getByCode(req.params.code);
    if (!detail) {
      res.status(404).json({ error: `Code ${req.params.code} not found in FY2027 ICD-10-CM.` });
      return;
    }
    res.json({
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
  });

  app.post('/api/extract-pdf', async (req, res) => {
    try {
      const body = req.body as { base64?: string; fileName?: string };
      if (typeof body.base64 !== 'string' || !body.base64.trim()) {
        res.status(400).json({ error: 'PDF content is required.' });
        return;
      }
      const { text, pageCount } = await extractTextFromPdfBase64(body.base64);
      res.json({
        fileName: body.fileName ?? 'document.pdf',
        pageCount,
        charCount: text.length,
        text,
      });
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Could not extract text from PDF.',
      });
    }
  });

  app.post('/api/pipeline/run', async (req, res) => {
    if (!resolveServerGateConfig().codingEnabled) {
      res.status(423).json({
        status: 'blocked_by_gate',
        coding_status: 'not_performed',
        blocked_reasons: [{ gate: 'coding_enabled_lock', message: 'Coding pipeline is disabled until reference provenance, completeness, and clinical validation are approved.' }],
        code_candidates: [],
      });
      return;
    }
    try {
      const body = req.body as {
        note_text?: string;
        pdf_base64?: string;
        jurisdiction?: 'US' | 'IN';
        service_date?: string;
        patient_ref?: string;
        use_ai?: boolean;
      };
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
        res.status(400).json({ error: 'Provide clinical note text or upload a text-selectable PDF.' });
        return;
      }

      // Cloud AI is invoked only after an explicit per-run user opt-in.
      const aiClinicalAnalysis = body.use_ai === true
        ? await analyzeClinicalDocumentWithAi(noteText)
        : undefined;

      const serviceDate = typeof body.service_date === 'string' ? body.service_date : '2027-01-01';
      const patientRef = typeof body.patient_ref === 'string' && body.patient_ref.trim() ? body.patient_ref.trim() : 'SYN-AUTO';
      const result =
        body.jurisdiction === 'IN'
          ? await runIndiaIcd11Pipeline({
              noteText,
              serviceDate,
              patientRef,
              sourceType,
              pageCount,
            })
          : runFullCodingPipeline(icdIndex, {
              noteText,
              jurisdiction: 'US',
              serviceDate,
              patientRef,
              sourceType,
              pageCount,
            });
      res.json({ ...result, aiClinicalAnalysis, extracted_text: noteText });
    } catch (err) {
      res.status(422).json({
        error: err instanceof Error ? err.message : 'Pipeline execution failed.',
      });
    }
  });

  app.post('/api/pipeline/recheck', (req, res) => {
    const body = req.body as {
      codes?: Array<{
        code: string;
        evidenceText?: string;
        sourceLocation?: string;
        sourceSnippet?: string;
        origin?: 'extracted' | 'combination_rule' | 'companion_z_code' | 'coder_selected';
      }>;
      note_text?: string;
      service_date?: string;
      patient_ref?: string;
      excluded_for_safety?: Array<{
        text: string;
        flags: string[];
        sourceLocation: string;
        sourceSnippet: string;
      }>;
      unmatched_conditions?: Array<{
        text: string;
        sourceLocation: string;
        suggestions: Array<{ code: string; title: string; score: number }>;
      }>;
      applied_guidelines?: string[];
    };
    const codes = Array.isArray(body.codes) ? body.codes : [];
    const noteText = typeof body.note_text === 'string' ? body.note_text : '';
    const result = recheckEditedCodeSet(icdIndex, {
      codes,
      noteText,
      serviceDate: typeof body.service_date === 'string' ? body.service_date : '2027-01-01',
      patientRef: typeof body.patient_ref === 'string' && body.patient_ref.trim() ? body.patient_ref.trim() : 'SYN-AUTO',
      excludedForSafety: Array.isArray(body.excluded_for_safety) ? body.excluded_for_safety : [],
      unmatchedConditions: Array.isArray(body.unmatched_conditions) ? body.unmatched_conditions : [],
      appliedGuidelines: Array.isArray(body.applied_guidelines) ? body.applied_guidelines : [],
    });
    res.json({ ...result, extracted_text: noteText });
  });

  app.post('/api/benchmark/run', (req, res) => {
    const body = req.body as { custom_cases?: BenchmarkCaseSpec[] };
    const custom = Array.isArray(body.custom_cases) ? body.custom_cases.slice(0, 20) : [];
    const summary = runBenchmarkSuite(icdIndex, custom);
    res.json(summary);
  });

  app.post('/api/coding/validate', (req, res) => {
    const body = req.body as { codes?: string[]; note_text?: string };
    const codes = Array.isArray(body.codes) ? body.codes.filter((c): c is string => typeof c === 'string') : [];
    const noteText = typeof body.note_text === 'string' ? body.note_text : '';
    const issues = icdIndex.validateCodeSet(codes);
    const combinationHints = analyzeCombinationAndCompanionHints(icdIndex, codes, noteText);
    res.json({
      codes,
      error_count: issues.filter((i) => i.severity === 'error').length,
      warning_count: issues.filter((i) => i.severity === 'warning').length,
      info_count: issues.filter((i) => i.severity === 'info').length,
      issues,
      combination_hints: combinationHints,
    });
  });

  app.post('/api/coding/batch-audit', (req, res) => {
    const body = req.body as { raw_codes?: string | string[] };
    const tokens = Array.isArray(body.raw_codes)
      ? body.raw_codes
      : typeof body.raw_codes === 'string'
        ? body.raw_codes.split(/[\s,;\n\r]+/)
        : [];
    const cleaned = tokens
      .map((t) => t.trim().toUpperCase())
      .filter((t) => t.length >= 2 && t.length <= 10)
      .slice(0, 150);

    const rows = cleaned.map((input, idx) => {
      const detail = icdIndex.getByCode(input);
      if (!detail) {
        return {
          sequence: idx + 1,
          input,
          code: input,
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
      const billableChildren = detail.children
        .filter((c) => c.billable)
        .slice(0, 5)
        .map((c) => ({ code: c.code, longDesc: c.longDesc }));
      return {
        sequence: idx + 1,
        input,
        code: detail.record.code,
        found: true,
        billable: detail.record.billable,
        description: detail.record.longDesc,
        parentCode: detail.record.parentCode,
        childSuggestions: billableChildren,
        hasExcludes1: detail.rules.excludes1.length > 0,
        hasCodeFirst: detail.rules.codeFirst.length > 0,
        hasUseAdditional: detail.rules.useAdditionalCode.length > 0,
      };
    });

    const validCodes = rows.filter((r) => r.found).map((r) => r.code);
    const issues = icdIndex.validateCodeSet(validCodes);
    const combinationHints = analyzeCombinationAndCompanionHints(icdIndex, validCodes, '');

    res.json({
      total_submitted: cleaned.length,
      valid_found: rows.filter((r) => r.found).length,
      billable_count: rows.filter((r) => r.billable).length,
      header_count: rows.filter((r) => r.found && !r.billable).length,
      not_found_count: rows.filter((r) => !r.found).length,
      rows,
      issues,
      combination_hints: combinationHints,
      reference_sha256: icdIndex.manifest.order_file_sha256,
    });
  });

  app.post('/api/extract', (req, res) => {
    const body = req.body as { text?: string; mode?: 'legacy_8_term' | 'expanded_homecare' };
    if (typeof body.text !== 'string' || !body.text.trim()) {
      res.status(400).json({ error: 'Clinical note text is required.' });
      return;
    }
    const mode = body.mode === 'legacy_8_term' ? 'legacy_8_term' : 'expanded_homecare';
    const evidence = extractEvidenceFromText(body.text, mode);
    res.json({
      mode,
      evidence_count: evidence.length,
      condition_count: evidence.filter((e) => e.category === 'condition_candidate').length,
      evidence,
    });
  });

  app.post('/api/coding/evaluate', (req, res) => {
    const body = req.body as {
      jurisdiction?: 'US' | 'IN';
      service_date?: string;
      note_text?: string;
      reviews?: ReviewInput[];
      gates?: Partial<GateConfig>;
    };

    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate = typeof body.service_date === 'string' ? body.service_date : '2027-01-01';
    const noteText = typeof body.note_text === 'string' ? body.note_text : '';
    const reviews = Array.isArray(body.reviews) ? body.reviews : [];
    // Safety-critical gate values are resolved on the server. Request data
    // may select a matching strategy, but cannot enable coding or relax guards.
    const gates: GateConfig = resolveServerGateConfig(body.gates);

    const blockedReasons: Array<{ gate: string; sourceRef: string; message: string }> = [];

    // Gate 1: Database constraint coding_enabled = 0
    if (!gates.codingEnabled) {
      blockedReasons.push({
        gate: 'coding_enabled_lock',
        sourceRef: 'backend/app/models/reference_artifact.py (ck_reference_artifact_coding_disabled)',
        message: 'Artifact coding_enabled is locked to false (0), so load_validated_reference_records() returns [].',
      });
    }

    // Gate 2: India national profile validation
    if (jurisdiction === 'IN' && !gates.indiaProfileValidated) {
      blockedReasons.push({
        gate: 'india_national_profile',
        sourceRef: 'backend/app/services/jurisdiction_coding.py (national_profile_validated=False)',
        message: 'India ICD-11 MMS release is unpinned and national/payer profile is unvalidated. No codes generated.',
      });
    }

    // Gate 3: US FY2027 effective-date window
    const dateInWindow = serviceDate >= US_EFFECTIVE_FROM && serviceDate <= US_EFFECTIVE_TO;
    if (jurisdiction === 'US' && gates.enforceEffectiveDate && !dateInWindow) {
      blockedReasons.push({
        gate: 'effective_date_window',
        sourceRef: 'backend/app/services/reference_sets.py (2026-10-01 to 2027-09-30)',
        message: `Service date ${serviceDate} falls outside the FY2027 ICD-10-CM effective window (${US_EFFECTIVE_FROM} – ${US_EFFECTIVE_TO}).`,
      });
    }

    if (blockedReasons.length > 0) {
      res.json({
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
      return;
    }

    // Filter eligible evidence items
    const eligible = reviews.filter((r) => {
      if (r.category !== 'condition_candidate') return false;
      if (r.decision === 'rejected') return false;
      if (gates.allowUnreviewed) return true;
      return r.decision === 'approved' || r.decision === 'edited';
    });

    if (jurisdiction === 'IN') {
      res.json({
        jurisdiction: 'IN',
        code_system: 'ICD-11 MMS',
        reference_version: 'WHO ICD-11 (not loaded locally)',
        service_date: serviceDate,
        status: 'reference_index_missing',
        coding_status: 'not_performed',
        blocked_reasons: [
          {
            gate: 'india_reference_missing',
            sourceRef: 'backend/app/services/who_icd_api.py',
            message:
              'India profile gate is simulated open, but no local WHO ICD-11 MMS release index is imported. US ICD-10-CM codes are strictly isolated and never substituted for India.',
          },
        ],
        code_candidates: [],
        ambiguous_matches: [],
        unmatched_items: eligible.map((e) => ({
          evidence_id: e.id,
          phrase: e.reviewed_text || e.original_text,
          reason: 'No local WHO ICD-11 MMS index available.',
        })),
        eligible_evidence_count: eligible.length,
        reference_sha256: null,
      });
      return;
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

    const ambiguousMatches: Array<{
      evidence_id: string;
      phrase: string;
      reason: string;
      options: CodeMatch[];
    }> = [];

    const unmatchedItems: Array<{
      evidence_id: string;
      phrase: string;
      reason: string;
    }> = [];

    for (const item of eligible) {
      const phrase = (item.reviewed_text || item.original_text || '').trim();
      if (!phrase) continue;

      // Explicit coder code selection overrides matcher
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
            reason: `Strict exact match returned ${exactHits.length} distinct records. Upstream matcher silently drops ambiguous terms.`,
            options: exactHits.slice(0, 8),
          });
        } else {
          // Offer helpful near suggestions even while explaining strict failure
          const near = icdIndex.matchTokenAssisted(phrase, gates.includeHeaders, 5);
          if (near.length > 0) {
            ambiguousMatches.push({
              evidence_id: item.id,
              phrase,
              reason:
                'No exact string match in FY2027 descriptions (blocked under strict_exact mode). Pick a specific billable code below or switch to Token-Assisted mode.',
              options: near,
            });
          } else {
            unmatchedItems.push({
              evidence_id: item.id,
              phrase,
              reason: 'No exact or partial match in FY2027 ICD-10-CM.',
            });
          }
        }
      } else {
        const hits = icdIndex.matchTokenAssisted(phrase, gates.includeHeaders, 8);
        if (hits.length === 0) {
          unmatchedItems.push({
            evidence_id: item.id,
            phrase,
            reason: 'No matching FY2027 ICD-10-CM descriptions found.',
          });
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
          // Top suggestion goes to candidates; remaining shown in ambiguity queue if close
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
    const validationIssues = icdIndex.validateCodeSet(candidateCodes);
    const combinationHints = analyzeCombinationAndCompanionHints(icdIndex, candidateCodes, noteText);

    res.json({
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
      validation_issues: validationIssues,
      combination_hints: combinationHints,
      eligible_evidence_count: eligible.length,
      reference_sha256: icdIndex.manifest.order_file_sha256,
    });
  });

  app.post('/api/em/calculate', (req, res) => {
    try {
      const result = calculateOfficeOutpatientEm(req.body as EmInput);
      res.json(result);
    } catch (err) {
      res.status(422).json({ error: err instanceof Error ? err.message : 'Invalid E/M input.' });
    }
  });

  let viteServer: { close: () => Promise<void> } | null = null;
  if (!isProd) {
    const { createServer } = await import('vite');
    const vite = await createServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    viteServer = vite;
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const HOST = process.env.HOST || '127.0.0.1';
  app.listen(PORT, HOST, () => {
  const httpServer = app.listen(PORT, '0.0.0.0', () => {
    console.log(`Homecare Coding Workbench listening on http://localhost:${PORT}`);
  });

  httpServer.on('error', (err) => {
    console.error('Server failed to start:', err);
    process.exit(1);
  });

  const shutdown = () => {
    httpServer.close(() => {
      if (viteServer) {
        void viteServer.close().finally(() => process.exit(0));
      } else {
        process.exit(0);
      }
    });
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.once('SIGTERM', shutdown);
  process.once('SIGINT', shutdown);
}

start().catch((err) => {
  console.error(err);
  process.exit(1);
});
