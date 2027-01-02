import { Icd10CmIndexCore, type TabularRuleEntry } from '../../server/icdIndexCore.ts';
import { runFullCodingPipeline } from '../../server/pipeline.ts';
import { MAX_BULK_CHARTS, runBulkCodingPipeline, type BulkChartInput } from '../../server/bulkPipeline.ts';
import { runBenchmarkSuite } from '../../server/benchmark.ts';
import { calculateEmEstimate, type MdmLevel } from '../../server/emCalculator.ts';
import { computeWorkflowInputKey, evaluateApprovalPolicy, evaluateClientAuditor } from '../../server/auditor.ts';

interface LoadedStaticIndex {
  index: Icd10CmIndexCore;
  manifest: {
    release: string;
    publisher: string;
    effectiveFrom: string;
    effectiveTo: string;
    orderFileSha256: string;
    tabularXmlSha256: string;
    codesWithRules: number;
  };
}

let indexPromise: Promise<LoadedStaticIndex> | null = null;

function getDataUrl(filename: string): string {
  const base = import.meta.env.BASE_URL || '/';
  return `${base.endsWith('/') ? base : `${base}/`}data/${filename}`;
}

async function getStaticIndex(): Promise<LoadedStaticIndex> {
  if (!indexPromise) {
    indexPromise = (async () => {
      const [tsvResp, rulesResp, manifestResp] = await Promise.all([
        fetch(getDataUrl('icd10cm-fy2027.tsv')),
        fetch(getDataUrl('icd10cm-fy2027-rules.json')),
        fetch(getDataUrl('icd10cm-fy2027-manifest.json')),
      ]);
      if (!tsvResp.ok) {
        throw new Error(`Unable to load FY2027 ICD-10-CM dataset (HTTP ${tsvResp.status}).`);
      }
      const rawTsv = await tsvResp.text();
      const rules = rulesResp.ok
        ? ((await rulesResp.json()) as Record<string, TabularRuleEntry>)
        : {};
      const m = manifestResp.ok
        ? ((await manifestResp.json()) as Record<string, unknown>)
        : {};

      const index = new Icd10CmIndexCore(rawTsv, rules);
      return {
        index,
        manifest: {
          release: String(m.release ?? 'FY2027'),
          publisher: String(m.publisher ?? 'CDC/NCHS'),
          effectiveFrom: String(m.effective_from ?? '2026-10-01'),
          effectiveTo: String(m.effective_to ?? '2027-09-30'),
          orderFileSha256: String(m.order_file_sha256 ?? ''),
          tabularXmlSha256: String(m.tabular_xml_sha256 ?? ''),
          codesWithRules: Number(m.codes_with_rules ?? index.rulesCount),
        },
      };
    })().catch((err) => {
      indexPromise = null;
      throw err;
    });
  }
  return indexPromise;
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function parseJsonBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== 'string') return {};
  try {
    return JSON.parse(init.body) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function handleStaticApi(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const rawUrl = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  const parsed = new URL(rawUrl, window.location.origin);
  const pathname = parsed.pathname;

  if (pathname === '/api/auth/me') {
    return jsonResponse({
      authenticated: true,
      setupRequired: false,
      envConfigured: false,
      username: 'local-browser',
      expiresAt: null,
      minPasswordLength: 12,
    });
  }

  if (pathname === '/api/who/config') {
    return jsonResponse({
      apiServerUrl: 'https://icd11restapi-developer-test.azurewebsites.net',
      apiSecured: false,
      mode: 'developer_test',
      releaseId: '2026-01',
      linearization: 'mms',
      oauthConfigured: false,
    });
  }

  if (pathname === '/api/ai/analyze') {
    return jsonResponse({
      provider: 'gemini',
      model: 'gemini-helium',
      status: 'unconfigured',
      findings: [],
      codeVerifications: [],
      issues: [],
      suggestions: [],
      elapsedMs: 0,
      limitations: [
        'Cloud Gemini AI requires the full server deployment and is disabled on static GitHub Pages. Local FY2027 coding rules and Tabular XML validation remain active.',
      ],
    });
  }

  if (pathname === '/api/ai/chat') {
    return jsonResponse({
      provider: 'gemini',
      model: 'gemini-helium',
      status: 'unconfigured',
      reply: '',
      referencedCodes: [],
      actionItems: [],
      followUpPrompts: [],
      elapsedMs: 0,
      error: 'AI chart chat requires the full server deployment and is unavailable on static GitHub Pages.',
    });
  }

  if (pathname === '/api/workflow/approvals') {
    return jsonResponse({ approvals: [] });
  }

  if (pathname.startsWith('/api/workflow/approvals/') || pathname === '/api/workflow/approvals/clear') {
    return jsonResponse({ ok: true });
  }

  if (pathname === '/api/em') {
    const body = parseJsonBody(init);
    const valid = new Set<MdmLevel>(['straightforward', 'low', 'moderate', 'high']);
    return jsonResponse(
      calculateEmEstimate({
        patientType: body.patientType === 'new' ? 'new' : 'established',
        problems: valid.has(body.problems as MdmLevel) ? (body.problems as MdmLevel) : 'low',
        data: valid.has(body.data as MdmLevel) ? (body.data as MdmLevel) : 'low',
        risk: valid.has(body.risk as MdmLevel) ? (body.risk as MdmLevel) : 'low',
        totalMinutes: typeof body.totalMinutes === 'number' && Number.isFinite(body.totalMinutes) ? body.totalMinutes : undefined,
      }),
    );
  }

  const { index, manifest } = await getStaticIndex();

  if (pathname === '/api/meta') {
    return jsonResponse({
      release: manifest.release,
      codeSystem: index.codeSystem,
      publisher: manifest.publisher,
      effectiveFrom: manifest.effectiveFrom,
      effectiveTo: manifest.effectiveTo,
      orderFileSha256: manifest.orderFileSha256,
      tabularXmlSha256: manifest.tabularXmlSha256,
      totalRecords: index.totalRecords,
      billableRecords: index.billableRecords,
      headerRecords: index.headerRecords,
      codesWithRules: index.rulesCount,
      chapters: index.chapters,
      aiConfigured: false,
      aiModel: 'server-only',
      whoConfigured: false,
    });
  }

  if (pathname === '/api/code') {
    const body = parseJsonBody(init);
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    if (!noteText.trim()) {
      return jsonResponse({ error: 'Please enter or upload clinical note text before running coding.' }, 400);
    }
    return jsonResponse(
      runFullCodingPipeline(index, {
        noteText: noteText.slice(0, 150_000),
        jurisdiction: body.jurisdiction === 'IN' ? 'IN' : 'US',
        serviceDate:
          typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
            ? body.serviceDate
            : new Date().toISOString().slice(0, 10),
        patientRef: typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART',
        sourceType: body.sourceType === 'pdf' || body.sourceType === 'ocr' ? body.sourceType : 'text',
        pageCount: typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) ? Math.max(1, Math.round(body.pageCount)) : 1,
      }),
    );
  }

  if (pathname === '/api/workflow/run') {
    const body = parseJsonBody(init);
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    if (!noteText.trim()) {
      return jsonResponse({ error: 'Please enter or upload clinical note text before running the review workflow.' }, 400);
    }
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const patientRef = typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART';
    const coding = runFullCodingPipeline(index, {
      noteText: noteText.slice(0, 150_000),
      jurisdiction,
      serviceDate,
      patientRef,
      sourceType: body.sourceType === 'pdf' || body.sourceType === 'ocr' ? body.sourceType : 'text',
      pageCount: typeof body.pageCount === 'number' && Number.isFinite(body.pageCount) ? Math.max(1, Math.round(body.pageCount)) : 1,
    });
    const aiAnalysis = {
      provider: 'gemini' as const,
      model: 'server-only',
      status: 'unconfigured' as const,
      overallVerdict: 'needs_review' as const,
      summary: 'Cloud Gemini AI requires the full server deployment. Static mode fails closed so unverified results cannot be approved cleanly.',
      codeVerifications: [],
      issues: [],
      suggestions: [],
      findings: [],
      limitations: ['Static GitHub Pages mode cannot run server-side Gemini verification.'],
      elapsedMs: 0,
    };
    const clientAudit = evaluateClientAuditor({
      jurisdiction,
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clinicianQueryCount: coding.clinicianQueries.length,
      questionableEncounterWarning: coding.pdgmAnalysis.questionableEncounterWarning,
      aiResult: jurisdiction === 'IN' ? null : aiAnalysis,
    });
    const approvalPolicy = evaluateApprovalPolicy({
      jurisdiction,
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clientAudit,
    });
    return jsonResponse({
      workflowRunId: `wf-static-${Date.now()}`,
      caseHash: computeWorkflowInputKey({ noteText, jurisdiction, serviceDate }),
      patientRef,
      jurisdiction,
      serviceDate,
      createdAt: new Date().toISOString(),
      createdBy: 'local-browser',
      coding: { ...coding, auditorStatus: clientAudit.status, auditorSummary: clientAudit.summary },
      aiAnalysis,
      clientAudit,
      approvalPolicy,
    });
  }

  if (pathname === '/api/workflow/approve') {
    const body = parseJsonBody(init);
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const patientRef = typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART';
    const decision = body.decision;
    const overrideReason = typeof body.overrideReason === 'string' ? body.overrideReason.trim() : '';
    if (!noteText.trim()) return jsonResponse({ error: 'Clinical note text is required.' }, 400);
    const coding = runFullCodingPipeline(index, {
      noteText: noteText.slice(0, 150_000),
      jurisdiction,
      serviceDate,
      patientRef,
      sourceType: 'text',
      pageCount: 1,
    });
    const clientAudit = evaluateClientAuditor({
      jurisdiction,
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clinicianQueryCount: coding.clinicianQueries.length,
      questionableEncounterWarning: coding.pdgmAnalysis.questionableEncounterWarning,
      aiResult: jurisdiction === 'IN' ? null : { status: 'unconfigured', codeVerifications: [], issues: [] },
    });
    const approvalPolicy = evaluateApprovalPolicy({
      jurisdiction,
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clientAudit,
    });
    if (decision === 'approve') {
      return jsonResponse({ error: 'Clean approval is unavailable in static mode because server-side Gemini verification cannot run.', clientAudit, approvalPolicy }, 409);
    }
    if (decision === 'approve_with_override' && (approvalPolicy.mode === 'hard_blocked' || overrideReason.length < approvalPolicy.minOverrideChars)) {
      return jsonResponse({ error: 'Provide a valid override rationale (hard coding errors cannot be overridden).', clientAudit, approvalPolicy }, 400);
    }
    return jsonResponse({
      approval: {
        id: `apr-static-${Date.now()}`,
        workflowRunId: null,
        caseHash: computeWorkflowInputKey({ noteText, jurisdiction, serviceDate }),
        patientRef,
        serviceDate,
        jurisdiction,
        outcome: decision === 'reject' ? 'rejected' : 'approved_with_override',
        auditorStatus: clientAudit.status,
        aiStatus: 'unconfigured',
        aiModel: 'server-only',
        candidateCoverage: null,
        overrideReason: overrideReason || undefined,
        blockerReasons: clientAudit.reasons,
        primaryCode: coding.pdgmAnalysis.primaryCode,
        clinicalGroup: coding.pdgmAnalysis.clinicalGroup,
        codeCount: coding.codes.length,
        queryCount: coding.clinicianQueries.length,
        codes: coding.codes,
        approvedBy: 'local-browser',
        signedAt: new Date().toISOString(),
        noteExcerpt: noteText.trim().slice(0, 200),
      },
      clientAudit,
      approvalPolicy,
    }, 201);
  }

  if (pathname === '/api/code/bulk') {
    const body = parseJsonBody(init);
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      return jsonResponse({ error: 'Provide at least one chart in items[] to run bulk coding.' }, 400);
    }
    if (rawItems.length > MAX_BULK_CHARTS) {
      return jsonResponse({ error: `Bulk request exceeds maximum of ${MAX_BULK_CHARTS} charts per call.` }, 400);
    }
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const defaultServiceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const items: BulkChartInput[] = rawItems.map((entry, idx) => {
      const obj = typeof entry === 'object' && entry !== null ? (entry as Record<string, unknown>) : {};
      return {
        id: typeof obj.id === 'string' ? obj.id : `bulk-${idx + 1}`,
        patientRef: typeof obj.patientRef === 'string' ? obj.patientRef : `SYN-B${String(idx + 1).padStart(3, '0')}`,
        noteText: typeof obj.noteText === 'string' ? obj.noteText : '',
        serviceDate: typeof obj.serviceDate === 'string' ? obj.serviceDate : defaultServiceDate,
        sourceType: obj.sourceType === 'pdf' || obj.sourceType === 'ocr' ? obj.sourceType : 'text',
        pageCount: typeof obj.pageCount === 'number' && Number.isFinite(obj.pageCount) ? obj.pageCount : 1,
      };
    });
    return jsonResponse(runBulkCodingPipeline(index, items, { jurisdiction, defaultServiceDate }));
  }

  if (pathname === '/api/search') {
    const q = parsed.searchParams.get('q') ?? '';
    const billableOnly = parsed.searchParams.get('billableOnly') === 'true';
    const chapter = parsed.searchParams.get('chapter') ?? 'ALL';
    const limitRaw = Number(parsed.searchParams.get('limit') ?? 60);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(150, Math.round(limitRaw))) : 60;
    const results = index.search(q, { billableOnly, chapter, limit });
    return jsonResponse({ query: q, count: results.length, results });
  }

  if (pathname.startsWith('/api/code/')) {
    const code = decodeURIComponent(pathname.slice('/api/code/'.length));
    const record = index.getByCode(code);
    if (!record) return jsonResponse({ error: 'Code not found in FY2027 ICD-10-CM index.' }, 404);
    return jsonResponse({
      record,
      ancestors: index.getAncestors(record.code),
      children: index.getChildren(record.code),
      moreSpecificSiblings: index.getMoreSpecificSiblings(record.code),
      rules: index.getEffectiveRules(record.code),
    });
  }

  if (pathname === '/api/validate-codes') {
    const body = parseJsonBody(init);
    const rawCodes = Array.isArray(body.codes)
      ? body.codes.filter((x): x is string => typeof x === 'string').slice(0, 60)
      : [];
    if (rawCodes.length === 0) {
      return jsonResponse({ error: 'Provide at least one ICD-10-CM code to validate.' }, 400);
    }
    return jsonResponse(index.validateManualCodeSet(rawCodes));
  }

  if (pathname === '/api/who/entity') {
    const body = parseJsonBody(init);
    const uri = typeof body.uri === 'string' ? body.uri.trim() : '';
    const lang = typeof body.language === 'string' && /^[a-z]{2}(?:-[A-Z]{2})?$/.test(body.language) ? body.language : 'en';
    if (!uri) return jsonResponse({ error: 'WHO ICD-11 entity URI is required.' }, 400);
    try {
      const parsedUri = new URL(uri);
      const isWhoHost = /^id\.who\.int$/i.test(parsedUri.hostname) || /^icd11restapi-developer-test\.azurewebsites\.net$/i.test(parsedUri.hostname);
      if (!isWhoHost || !/^\/icd\/(release\/11\/|entity\/)/i.test(parsedUri.pathname)) {
        return jsonResponse({ error: 'Invalid or disallowed WHO ICD-11 entity URI.' }, 400);
      }
      const target = `https://icd11restapi-developer-test.azurewebsites.net${parsedUri.pathname}${parsedUri.search}`;
      const resp = await fetch(target, {
        headers: {
          Accept: 'application/json',
          'Accept-Language': lang,
          'API-Version': 'v2',
        },
      });
      if (!resp.ok) {
        return jsonResponse({ error: `WHO ICD-11 test server returned HTTP ${resp.status}.` }, 502);
      }
      const { isCodeBearingWhoEntity, parseWhoIcdConcept } = await import('../../server/whoIcdSchema.ts');
      const concept = parseWhoIcdConcept(await resp.json());
      return jsonResponse({
        entityUri: concept.entityUri,
        code: concept.code,
        title: concept.title,
        fullySpecifiedName: concept.fullySpecifiedName,
        definition: concept.definition ?? concept.longDefinition,
        releaseId: concept.releaseId,
        releaseDate: concept.releaseDate,
        classKind: concept.classKind,
        isCodeBearing: isCodeBearingWhoEntity(concept),
        synonyms: concept.synonyms.slice(0, 8),
        inclusionTerms: concept.inclusionTerms.slice(0, 8),
        exclusionTerms: concept.exclusionTerms.slice(0, 8),
        codingNotes: concept.codingNotes.slice(0, 6),
        codingHints: concept.codingHints.slice(0, 6),
        browserUrl: concept.browserUrl,
      });
    } catch {
      return jsonResponse({ error: 'Unable to load WHO ICD-11 entity details from developer test server.' }, 502);
    }
  }

  if (pathname === '/api/benchmark') {
    return jsonResponse(runBenchmarkSuite(index));
  }

  return jsonResponse({ error: 'Endpoint unavailable in static GitHub Pages mode.' }, 404);
}
