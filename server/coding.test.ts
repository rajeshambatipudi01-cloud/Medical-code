import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Icd10CmIndex } from './icdIndex.ts';
import { runFullCodingPipeline } from './pipeline.ts';
import { runBenchmarkSuite } from './benchmark.ts';
import { analyzeClinicalDocumentWithAi } from './clinicalAi.ts';

const index = new Icd10CmIndex(path.join(process.cwd(), 'data'));

test('loads official 98,403 FY2027 ICD-10-CM records with 74,879 billable codes', () => {
  assert.equal(index.totalRecords, 98403);
  assert.equal(index.billableRecords, 74879);
  assert.equal(index.headerRecords, 23524);
});

test('trailing negated qualifiers do not discard confirmed diagnoses', () => {
  const res = runFullCodingPipeline(index, {
    noteText: [
      'Assessment:',
      '1. Type 2 diabetes mellitus with hyperglycemia, no fever.',
      '2. Chronic systolic heart failure, without edema.',
      '3. Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection.',
      '4. Chronic kidney disease stage 3b.',
    ].join('\n'),
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  const codes = new Set(res.codes.map((c) => c.code));
  for (const expected of ['E11.65', 'E11.22', 'I50.22', 'L89.152', 'N18.32']) {
    assert.ok(codes.has(expected), `Expected ${expected} in ${[...codes].join(', ')}`);
  }
});

test('prose word "a" after CKD stage 3 stays N18.30', () => {
  const res = runFullCodingPipeline(index, {
    noteText: 'History: Chronic kidney disease stage 3 a week ago had routine labs.',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  const codes = res.codes.map((c) => c.code);
  assert.ok(codes.includes('N18.30'));
  assert.ok(!codes.includes('N18.31'));
});

test('PDF split-line CKD stage 3b resolves to N18.32', () => {
  const res = runFullCodingPipeline(index, {
    noteText: '[Page 1]\nType 2 diabetes mellitus with hyperglycemia.\nChronic kidney disease stage 3\nb\n',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
    sourceType: 'pdf',
  });
  const codes = new Set(res.codes.map((c) => c.code));
  assert.ok(codes.has('N18.32'));
  assert.ok(codes.has('E11.65'));
  assert.ok(codes.has('E11.22'));
});

test('T2DM + diabetic polyneuropathy + CKD 4 resolves to I12.9, E11.42, E11.22, N18.4 (no E10.42 or E11.65)', () => {
  const res = runFullCodingPipeline(index, {
    noteText: 'Assessment: Essential hypertension. Type 2 diabetes mellitus. Diabetic polyneuropathy. Chronic kidney disease stage 4.',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  const codes = new Set(res.codes.map((c) => c.code));
  for (const expected of ['I12.9', 'E11.42', 'E11.22', 'N18.4']) {
    assert.ok(codes.has(expected), `Expected ${expected} in ${[...codes].join(', ')}`);
  }
  assert.ok(!codes.has('E10.42'));
  assert.ok(!codes.has('E11.65'));
  assert.ok(!codes.has('I10'));
  assert.ok(!codes.has('E11.9'));
});

test('India jurisdiction strictly isolates US ICD-10-CM codes', () => {
  const res = runFullCodingPipeline(index, {
    noteText: 'Essential hypertension. Type 2 diabetes mellitus with hyperglycemia.',
    jurisdiction: 'IN',
    serviceDate: '2026-10-15',
  });
  assert.equal(res.codes.length, 0);
  assert.equal(res.auditorStatus, 'india_isolation');
});

test('benchmark suite achieves 100% micro precision, recall, F1, and safety avoidance', () => {
  const bench = runBenchmarkSuite(index);
  assert.equal(bench.microPrecision, 100, JSON.stringify(bench.cases, null, 2));
  assert.equal(bench.microRecall, 100, JSON.stringify(bench.cases, null, 2));
  assert.equal(bench.microF1, 100);
  assert.equal(bench.safetyPassed, bench.safetyTotal);
});

test('cloud AI reports unconfigured gracefully when API key is missing', async () => {
  const { chatWithClinicalAi } = await import('./clinicalAi.ts');
  const prev = process.env.GEMINI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  try {
    const out = await analyzeClinicalDocumentWithAi('Essential hypertension.');
    assert.equal(out.status, 'unconfigured');
    assert.equal(out.findings.length, 0);
    assert.deepEqual(out.codeVerifications, []);

    const chatOut = await chatWithClinicalAi({
      noteText: 'Essential hypertension.',
      messages: [{ role: 'user', content: 'Verify assigned codes' }],
      icdIndex: index,
    });
    assert.equal(chatOut.status, 'unconfigured');
    assert.equal(chatOut.referencedCodes.length, 0);
    assert.ok(chatOut.error?.includes('GEMINI_API_KEY'));
  } finally {
    if (prev !== undefined) process.env.GEMINI_API_KEY = prev;
  }
});

test('loads 10,100 official CDC Tabular XML rules and flags Excludes1 conflicts', () => {
  assert.equal(index.rulesCount, 10100);
  const rules = index.getEffectiveRules('E11.65');
  assert.ok(rules.inheritedFrom.includes('E11'));
  assert.ok(rules.excludes1.some((line) => line.includes('E10')));
  const issues = index.validateCodeSet(['E10.65', 'E11.65']);
  assert.ok(issues.some((i) => i.ruleType === 'Excludes1' && i.severity === 'error'));
});

test('E/M calculator applies 2-of-3 MDM and higher total time accurately', async () => {
  const { calculateEmEstimate } = await import('./emCalculator.ts');
  const byMdm = calculateEmEstimate({ patientType: 'established', problems: 'moderate', data: 'low', risk: 'moderate' });
  assert.equal(byMdm.cptCode, '99214');
  assert.equal(byMdm.chosenBy, 'mdm');

  const byTime = calculateEmEstimate({ patientType: 'established', problems: 'low', data: 'low', risk: 'low', totalMinutes: 45 });
  assert.equal(byTime.cptCode, '99215');
  assert.equal(byTime.chosenBy, 'time');
});

test('AuthManager persists salted scrypt credentials and locks first-run setup once claimed', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const { AuthManager } = await import('./auth.ts');
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-auth-test-'));
  const prevEnv = process.env.ADMIN_PASSWORD;
  delete process.env.ADMIN_PASSWORD;
  try {
    const mgr = new AuthManager(tmpDir);
    assert.equal(mgr.isSetupRequired(), true);
    await mgr.setupInitialAdmin('coderadmin', 'VeryStrongPass!2027');
    assert.equal(mgr.isSetupRequired(), false);
    assert.equal(await mgr.verifyCredentials('coderadmin', 'VeryStrongPass!2027'), 'coderadmin');
    assert.equal(await mgr.verifyCredentials('coderadmin', 'WrongPass!2027'), null);
    await assert.rejects(() => mgr.setupInitialAdmin('other', 'AnotherStrongPass!123'));

    // Reloading from disk preserves claimed state
    const mgrReloaded = new AuthManager(tmpDir);
    assert.equal(mgrReloaded.isSetupRequired(), false);
    assert.equal(await mgrReloaded.verifyCredentials('coderadmin', 'VeryStrongPass!2027'), 'coderadmin');
  } finally {
    if (prevEnv !== undefined) process.env.ADMIN_PASSWORD = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('WHO ICD-11 config validates base URLs and selects test vs OAuth mode safely', async () => {
  const { getWhoClientConfig, validateWhoBaseUrl } = await import('./whoIcd11.ts');
  assert.equal(validateWhoBaseUrl('javascript:alert(1)'), null);
  assert.equal(validateWhoBaseUrl('http://169.254.169.254/latest/meta-data'), null);
  assert.equal(validateWhoBaseUrl('https://id.who.int/'), 'https://id.who.int');

  const prevId = process.env.WHO_ICD_CLIENT_ID;
  const prevSecret = process.env.WHO_ICD_CLIENT_SECRET;
  const prevBase = process.env.WHO_ICD_BASE_URL;
  const prevRelease = process.env.WHO_ICD_RELEASE;
  delete process.env.WHO_ICD_CLIENT_ID;
  delete process.env.WHO_ICD_CLIENT_SECRET;
  delete process.env.WHO_ICD_BASE_URL;
  delete process.env.WHO_ICD_RELEASE;
  try {
    const devCfg = getWhoClientConfig();
    assert.equal(devCfg.mode, 'developer_test');
    assert.equal(devCfg.apiSecured, false);
    assert.equal(devCfg.releaseId, '2026-01');
    assert.equal(devCfg.warning, undefined);

    process.env.WHO_ICD_CLIENT_ID = 'only-id';
    const partialCfg = getWhoClientConfig();
    assert.equal(partialCfg.mode, 'developer_test');
    assert.ok(partialCfg.warning?.includes('WHO_ICD_CLIENT_SECRET'));

    delete process.env.WHO_ICD_CLIENT_ID;
    process.env.WHO_ICD_BASE_URL = 'https://id.who.int';
    const unauthProdBase = getWhoClientConfig();
    assert.equal(unauthProdBase.mode, 'developer_test');
    assert.equal(unauthProdBase.apiSecured, false);
    assert.ok(unauthProdBase.warning?.includes('WHO_ICD_CLIENT_ID'));

    delete process.env.WHO_ICD_BASE_URL;
    process.env.WHO_ICD_CLIENT_ID = '"demo-id"';
    process.env.WHO_ICD_CLIENT_SECRET = "'demo-secret'";
    process.env.WHO_ICD_RELEASE = '2025-01';
    const prodCfg = getWhoClientConfig();
    assert.equal(prodCfg.mode, 'production_oauth');
    assert.equal(prodCfg.apiSecured, true);
    assert.equal(prodCfg.apiServerUrl, 'https://id.who.int');
    assert.equal(prodCfg.releaseId, '2025-01');

    process.env.WHO_ICD_BASE_URL = 'http://169.254.169.254/bad';
    const blocked = getWhoClientConfig();
    assert.equal(blocked.apiServerUrl, 'https://id.who.int');
    assert.ok(blocked.warning);
  } finally {
    if (prevId !== undefined) process.env.WHO_ICD_CLIENT_ID = prevId; else delete process.env.WHO_ICD_CLIENT_ID;
    if (prevSecret !== undefined) process.env.WHO_ICD_CLIENT_SECRET = prevSecret; else delete process.env.WHO_ICD_CLIENT_SECRET;
    if (prevBase !== undefined) process.env.WHO_ICD_BASE_URL = prevBase; else delete process.env.WHO_ICD_BASE_URL;
    if (prevRelease !== undefined) process.env.WHO_ICD_RELEASE = prevRelease; else delete process.env.WHO_ICD_RELEASE;
  }
});

test('WHO OAuth token exchange uses HTTP Basic authorization and form-encoded grant/scope', async () => {
  const { fetchWhoAccessToken } = await import('./whoIcd11.ts');
  const prevId = process.env.WHO_ICD_CLIENT_ID;
  const prevSecret = process.env.WHO_ICD_CLIENT_SECRET;
  const prevFetch = globalThis.fetch;

  let capturedUrl = '';
  let capturedAuth = '';
  let capturedBody = '';

  process.env.WHO_ICD_CLIENT_ID = 'test-client-id-basic';
  process.env.WHO_ICD_CLIENT_SECRET = 'test-client-secret-basic';
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuth = headers.get('Authorization') ?? '';
    capturedBody = String(init?.body ?? '');
    return new Response(JSON.stringify({ access_token: 'mock-who-token', expires_in: 3600 }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  }) as typeof fetch;

  try {
    const token = await fetchWhoAccessToken();
    assert.equal(token, 'mock-who-token');
    assert.equal(capturedUrl, 'https://icdaccessmanagement.who.int/connect/token');
    const expectedBasic = Buffer.from('test-client-id-basic:test-client-secret-basic').toString('base64');
    assert.equal(capturedAuth, `Basic ${expectedBasic}`);
    assert.equal(capturedBody, 'grant_type=client_credentials&scope=icdapi_access');
  } finally {
    globalThis.fetch = prevFetch;
    if (prevId !== undefined) process.env.WHO_ICD_CLIENT_ID = prevId; else delete process.env.WHO_ICD_CLIENT_ID;
    if (prevSecret !== undefined) process.env.WHO_ICD_CLIENT_SECRET = prevSecret; else delete process.env.WHO_ICD_CLIENT_SECRET;
  }
});

test('WHO ICD JSON-LD schema adapter parses compact and full URI keys safely', async () => {
  const { isCodeBearingWhoEntity, parseWhoIcdConcept } = await import('./whoIcdSchema.ts');
  const concept = parseWhoIcdConcept({
    '@context': {
      code: 'http://id.who.int/icd/schema/code',
      title: 'http://www.w3.org/2004/02/skos/core#prefLabel',
      definition: 'http://www.w3.org/2004/02/skos/core#definition',
      parent: 'http://www.w3.org/2004/02/skos/core#broaderTransitive',
      child: 'http://www.w3.org/2004/02/skos/core#narrowerTransitive',
      releaseId: 'http://id.who.int/icd/schema/releaseId',
      releaseDate: 'http://id.who.int/icd/schema/releaseDate',
      classKind: 'http://id.who.int/icd/schema/classKind',
      synonym: 'http://www.w3.org/2004/02/skos/core#altLabel',
      codingNote: 'http://id.who.int/icd/schema/codingNote',
    },
    '@id': 'http://id.who.int/icd/release/11/2026-01/mms/BA00',
    code: 'BA00',
    title: { '@value': 'Example condition', '@language': 'en' },
    definition: 'A synthetic fixture definition.',
    parent: ['http://id.who.int/icd/release/11/2026-01/mms/BA0Z'],
    child: [{ '@id': 'http://id.who.int/icd/release/11/2026-01/mms/BA001' }],
    releaseId: '2026-01',
    releaseDate: '2026-01-01',
    classKind: 'category',
    synonym: ['Example synonym'],
    codingNote: ['Synthetic coding note'],
  });
  assert.equal(concept.entityUri, 'http://id.who.int/icd/release/11/2026-01/mms/BA00');
  assert.equal(concept.code, 'BA00');
  assert.equal(concept.title, 'Example condition');
  assert.deepEqual(concept.parents, ['http://id.who.int/icd/release/11/2026-01/mms/BA0Z']);
  assert.deepEqual(concept.children, ['http://id.who.int/icd/release/11/2026-01/mms/BA001']);
  assert.equal(isCodeBearingWhoEntity(concept), true);

  const chapter = parseWhoIcdConcept({
    '@id': 'http://id.who.int/icd/release/11/2026-01/mms/chapter01',
    'http://www.w3.org/2004/02/skos/core#prefLabel': [{ '@value': 'Chapter one' }],
    'http://www.w3.org/2004/02/skos/core#broaderTransitive': [],
    'http://id.who.int/icd/schema/classKind': 'chapter',
  });
  assert.equal(chapter.title, 'Chapter one');
  assert.equal(chapter.classKind, 'chapter');
  assert.equal(chapter.code, null);
  assert.equal(isCodeBearingWhoEntity(chapter), false);

  assert.throws(() => parseWhoIcdConcept(null), /must be a JSON object/);
});

test('validateManualCodeSet catches unknown codes, non-billable headers, and Excludes1 conflicts', () => {
  const res = index.validateManualCodeSet(['E11.65', 'E10.65', 'E11', 'Z99.999']);
  assert.equal(res.allValid, false);
  assert.deepEqual(res.unknownCodes, ['Z99.999']);
  assert.deepEqual(res.headerCodes, ['E11']);
  assert.ok(res.issues.some((i) => i.ruleType === 'Excludes1' && i.severity === 'error'));
  assert.ok(res.errorCount >= 3);

  const ok = index.validateManualCodeSet(['E11.65', 'I10']);
  assert.equal(ok.allValid, true);
  assert.equal(ok.unknownCodes.length, 0);
  assert.equal(ok.headerCodes.length, 0);
});

test('resolveWhoEntityUrl enforces SSRF host and path allow-lists', async () => {
  const { resolveWhoEntityUrl } = await import('./whoIcd11.ts');
  const devConfig = {
    apiServerUrl: 'https://icd11restapi-developer-test.azurewebsites.net',
    apiSecured: false,
    mode: 'developer_test' as const,
    releaseId: '2026-01',
    linearization: 'mms',
    oauthConfigured: false,
  };
  assert.equal(
    resolveWhoEntityUrl('http://id.who.int/icd/release/11/2026-01/mms/BA00', devConfig),
    'https://icd11restapi-developer-test.azurewebsites.net/icd/release/11/2026-01/mms/BA00',
  );
  assert.equal(resolveWhoEntityUrl('http://169.254.169.254/icd/entity/1', devConfig), null);
  assert.equal(resolveWhoEntityUrl('https://evil.example.com/icd/entity/1', devConfig), null);
  assert.equal(resolveWhoEntityUrl('https://id.who.int/admin/secret', devConfig), null);
});

test('runBulkCodingPipeline processes multi-chart batches, isolates errors, and respects India separation', async () => {
  const { runBulkCodingPipeline } = await import('./bulkPipeline.ts');
  const usBulk = runBulkCodingPipeline(
    index,
    [
      {
        id: 'b1',
        patientRef: 'SYN-B1',
        noteText: 'Essential hypertension. Type 2 diabetes mellitus with hyperglycemia. Chronic kidney disease stage 3b.',
      },
      {
        id: 'b2',
        patientRef: 'SYN-B2',
        noteText: '   ',
      },
      {
        id: 'b3',
        patientRef: 'SYN-B3',
        noteText: 'Pressure ulcer of the sacral region, stage 2, without tunneling or signs of infection.',
      },
    ],
    { jurisdiction: 'US', defaultServiceDate: '2026-10-15' },
  );

  assert.equal(usBulk.summary.total, 3);
  assert.equal(usBulk.summary.succeeded, 2);
  assert.equal(usBulk.summary.failed, 1);
  assert.ok(usBulk.summary.totalCodes >= 3);
  assert.equal(usBulk.results[1].status, 'error');
  assert.equal(usBulk.results[0].status, 'done');
  assert.ok(usBulk.results[0].result?.codes.some((c) => c.code === 'N18.32'));

  const inBulk = runBulkCodingPipeline(
    index,
    [{ id: 'in1', patientRef: 'IN-01', noteText: 'Essential hypertension. Type 2 diabetes mellitus.' }],
    { jurisdiction: 'IN', defaultServiceDate: '2026-10-15' },
  );
  assert.equal(inBulk.summary.succeeded, 1);
  assert.equal(inBulk.summary.totalCodes, 0);
  assert.equal(inBulk.results[0].result?.auditorStatus, 'india_isolation');
});

test('parseCsvRows handles quoted commas, escaped quotes, and multi-line clinical notes', async () => {
  const { parseCsvRows } = await import('../src/lib/exportUtils.ts');
  const csv = [
    'patient_ref,service_date,note_text',
    '"SYN-1","2026-10-15","Line 1, ""quoted""\nLine 2: Hypertension."',
    'SYN-2,2026-10-16,COPD with acute exacerbation.',
  ].join('\n');
  const rows = parseCsvRows(csv);
  assert.equal(rows.length, 3);
  assert.equal(rows[1][0], 'SYN-1');
  assert.equal(rows[1][2], 'Line 1, "quoted"\nLine 2: Hypertension.');
  assert.equal(rows[2][0], 'SYN-2');
});

test('expanded FY2027 home-health clinical rules emit verified billable codes and apply suppression', () => {
  const res = runFullCodingPipeline(index, {
    noteText: [
      'Type 2 diabetes with peripheral angiopathy with gangrene.',
      'Type 2 diabetes with diabetic autonomic neuropathy.',
      'Mild intermittent asthma.',
      'BPH with LUTS.',
      'Chronic venous insufficiency.',
      'Lymphedema.',
      'Generalized weakness.',
      'Hemiplegia following cerebral infarction affecting right dominant side.',
      'Personal history of DVT.',
      'Chronic kidney disease stage 3a.',
      'Anemia.',
      'Chronic pain.',
      'Unsteadiness on feet.',
    ].join('\n'),
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });

  const codes = new Set(res.codes.map((c) => c.code));
  const expected = ['E11.52', 'E11.43', 'E11.22', 'J45.20', 'N40.1', 'I87.2', 'I89.0', 'R53.1', 'I69.351', 'Z86.718', 'N18.31', 'D63.1', 'G89.29', 'R26.81'];
  for (const code of expected) {
    assert.ok(codes.has(code), `Expected ${code} in ${[...codes].join(', ')}`);
    const entry = index.getByCode(code);
    assert.ok(entry?.billable, `Expected ${code} to be billable in FY2027 TSV`);
  }
  for (const suppressed of ['E11.51', 'E11.42', 'E11.9', 'J45.909', 'N40.0', 'D64.9']) {
    assert.ok(!codes.has(suppressed), `Expected ${suppressed} to be suppressed`);
  }
});

test('false-positive diagnosis traps are strictly rejected across rules and sections', () => {
  const res = runFullCodingPipeline(index, {
    noteText: [
      'Assessment:',
      'Diabetic peripheral angiopathy.',
      'Pulmonary hypertension.',
      'Portal hypertension.',
      'Medication bottle cap opened easily.',
      'Respiratory depression resolved.',
      'ST depression noted on old ECG.',
      'Iron deficiency anemia.',
      'Anemia of chronic disease.',
      'Scheduled for right total knee replacement next month.',
      'No fever, pneumonia, or sepsis.',
      'COPD ruled out.',
      'No personal history of DVT.',
      'Type 1 diabetes mellitus with diabetic autonomic neuropathy.',
      'Type 2 diabetes mellitus? No, Type 1 only.',
      'Family History:',
      'Essential hypertension.',
      'Chronic kidney disease stage 3a.',
      'Depression.',
      'Pressure ulcer of the sacral region, stage 2.',
    ].join('\n'),
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });

  const codes = new Set(res.codes.map((c) => c.code));
  // Bare diabetic peripheral angiopathy must be E11.51 (NOT E11.52 gangrene!)
  assert.ok(codes.has('E11.51'), `Expected E11.51 (without gangrene) in ${[...codes].join(', ')}`);
  assert.ok(!codes.has('E11.52'), 'Must NOT upcode bare peripheral angiopathy to E11.52 gangrene');
  // Non-essential HTN, bare "cap", non-psych depression, iron/ACD anemia, planned TKA, negated lists, trailing ruled out, family history section must NOT emit false codes
  for (const forbidden of ['I10', 'J18.9', 'A41.9', 'J44.9', 'F32.A', 'D64.9', 'Z96.651', 'Z86.718', 'N18.31', 'L89.152']) {
    assert.ok(!codes.has(forbidden), `False positive ${forbidden} emitted in ${[...codes].join(', ')}`);
  }
});

test('Client Auditor fails closed on empty notes, missing AI, AI outages, incomplete candidates, and unsupported verdicts', async () => {
  const { evaluateClientAuditor, reconcileCandidateVerifications } = await import('./auditor.ts');

  // 1) Empty note -> blocked (never 'ready')
  const emptyRes = runFullCodingPipeline(index, {
    noteText: 'Patient resting comfortably.',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  assert.equal(emptyRes.auditorStatus, 'blocked');

  // 2a) Clean deterministic codes without warnings or AI audit -> pending_ai_verification (never 'ready')
  const detRes = runFullCodingPipeline(index, {
    noteText: 'Assessment:\nEssential hypertension.\nHyperlipidemia.',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  assert.equal(detRes.auditorStatus, 'pending_ai_verification');

  // 2b) Tabular XML CodeFirst warning before AI audit -> review_queries (fail-closed)
  const warnRes = runFullCodingPipeline(index, {
    noteText: 'Assessment:\nEssential hypertension.\nChronic systolic heart failure.',
    jurisdiction: 'US',
    serviceDate: '2026-10-15',
  });
  assert.equal(warnRes.auditorStatus, 'review_queries');

  // 3) AI outage / unconfigured / invalid -> blocked
  for (const badStatus of ['unconfigured', 'unavailable', 'invalid_response'] as const) {
    const out = evaluateClientAuditor({
      jurisdiction: 'US',
      codes: detRes.codes,
      tabularValidationIssues: [],
      clinicianQueryCount: 0,
      aiResult: { status: badStatus, codeVerifications: [], issues: [] },
    });
    assert.equal(out.status, 'blocked', `Expected ${badStatus} to fail closed to blocked`);
    assert.equal(out.canSignOffCleanly, false);
  }

  // 4) Incomplete candidate coverage (one code missing) -> blocked
  const firstCode = detRes.codes[0].code;
  const incomplete = reconcileCandidateVerifications(
    detRes.codes.map((c) => c.code),
    [{ code: firstCode, verdict: 'supported', reason: 'ok', evidenceQuote: 'q', suggestion: '' }],
  );
  assert.equal(incomplete.coverage.complete, false);
  assert.ok(incomplete.coverage.missingCodes.length >= 1);
  const incAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: detRes.codes,
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: { status: 'completed', codeVerifications: incomplete.verifications, issues: [] },
  });
  assert.equal(incAudit.status, 'blocked');

  // 5) Conflicting verdicts pick strictest
  const conflicted = reconcileCandidateVerifications(
    [firstCode],
    [
      { code: firstCode, verdict: 'supported', reason: 'ok', evidenceQuote: 'q', suggestion: '' },
      { code: firstCode, verdict: 'unsupported', reason: 'nope', evidenceQuote: '', suggestion: 'drop' },
    ],
  );
  assert.equal(conflicted.verifications[0].verdict, 'unsupported');
  assert.deepEqual(conflicted.coverage.conflictingCodes, [firstCode]);

  // 6) Complete 1:1 supported verification WITH explicit verified quotes and zero errors/queries -> ONLY NOW 'ready'
  const cleanAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: detRes.codes,
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: {
      status: 'completed',
      codeVerifications: detRes.codes.map((c) => ({
        code: c.code,
        verdict: 'supported',
        reason: 'Verbatim match',
        evidenceQuote: c.verbatimQuote,
        suggestion: '',
        quoteVerified: true,
      })),
      issues: [],
    },
  });
  assert.equal(cleanAudit.status, 'ready');
  assert.equal(cleanAudit.canSignOffCleanly, true);

  // 7) Phase 1 acceptance criterion: omitted evidenceStatus on generated code MUST NEVER receive ready
  const uncheckedEvidenceAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: [{ code: 'I10', billable: true }],
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: {
      status: 'completed',
      codeVerifications: [{ code: 'I10', verdict: 'supported', reason: 'ok', evidenceQuote: 'Essential hypertension.', suggestion: '', quoteVerified: true }],
      issues: [],
    },
  });
  assert.notEqual(uncheckedEvidenceAudit.status, 'ready');
  assert.equal(uncheckedEvidenceAudit.canSignOffCleanly, false);
  assert.equal(uncheckedEvidenceAudit.evidenceSummary.verified, 0);
  assert.equal(uncheckedEvidenceAudit.evidenceSummary.missing, 1);

  // 8) Phase 1 acceptance criterion: omitted quoteVerified on AI supported verdict MUST NEVER receive ready
  const uncheckedAiQuoteAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: [{ code: 'I10', billable: true, evidenceStatus: 'verified' }],
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: {
      status: 'completed',
      codeVerifications: [{ code: 'I10', verdict: 'supported', reason: 'ok', evidenceQuote: 'Essential hypertension.', suggestion: '' }],
      issues: [],
    },
  });
  assert.notEqual(uncheckedAiQuoteAudit.status, 'ready');
  assert.equal(uncheckedAiQuoteAudit.canSignOffCleanly, false);
});

test('connected 4-stage workflow enforces SHA-256 staleness checks, hard blocks, override rationale, and persists approvals', async () => {
  const os = await import('node:os');
  const fs = await import('node:fs');
  const { WorkflowStore, computeServerCaseHash, submitWorkflowApproval } = await import('./workflowStore.ts');
  const { evaluateApprovalPolicy, evaluateClientAuditor } = await import('./auditor.ts');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hc-wf-test-'));
  try {
    const store = new WorkflowStore(tmpDir);
    const cleanNote = 'Assessment:\nEssential hypertension.\nHyperlipidemia.';
    const serviceDate = '2026-10-15';

    // 1) Hard block (0 codes) rejects BOTH clean approve and override (422)
    const hardRes = submitWorkflowApproval(index, store, {
      noteText: 'Patient resting comfortably.',
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-EMPTY',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve_with_override',
      overrideReason: 'Attempting to override empty chart should still fail hard.',
      approvedBy: 'coder-1',
    });
    assert.equal(hardRes.ok, false);
    assert.equal(hardRes.httpStatus, 422);

    // 2) Clean approve WITHOUT server AI verification fails closed (409)
    const unverifiedRes = submitWorkflowApproval(index, store, {
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-UNVER',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve',
      approvedBy: 'coder-1',
    });
    assert.equal(unverifiedRes.ok, false);
    assert.equal(unverifiedRes.httpStatus, 409);

    // Save a server-verified clean workflow run (1:1 supported coverage)
    const coding = runFullCodingPipeline(index, { noteText: cleanNote, jurisdiction: 'US', serviceDate });
    const cleanHash = computeServerCaseHash({
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      codes: coding.codes.map((c) => c.code),
    });
    const cleanAi = {
      provider: 'gemini' as const,
      model: 'gemini-helium',
      status: 'completed' as const,
      overallVerdict: 'aligned' as const,
      summary: 'All codes supported.',
      codeVerifications: coding.codes.map((c) => ({
        code: c.code,
        verdict: 'supported' as const,
        reason: 'Matches note verbatim',
        evidenceQuote: c.verbatimQuote,
        suggestion: '',
        quoteVerified: true,
      })),
      issues: [],
      suggestions: [],
      findings: [],
      limitations: [],
      elapsedMs: 100,
    };
    const cleanAudit = evaluateClientAuditor({
      jurisdiction: 'US',
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clinicianQueryCount: coding.clinicianQueries.length,
      aiResult: cleanAi,
    });
    const cleanPolicy = evaluateApprovalPolicy({
      jurisdiction: 'US',
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clientAudit: cleanAudit,
    });
    store.saveRun({
      workflowRunId: 'wf-clean-1',
      caseHash: cleanHash,
      patientRef: 'SYN-CLEAN',
      jurisdiction: 'US',
      serviceDate,
      createdAt: new Date().toISOString(),
      createdBy: 'coder-1',
      coding,
      aiAnalysis: cleanAi,
      clientAudit: cleanAudit,
      approvalPolicy: cleanPolicy,
    });

    // 3) Stale note edit invalidates clean workflowRunId (409)
    const staleRes = submitWorkflowApproval(index, store, {
      workflowRunId: 'wf-clean-1',
      noteText: `${cleanNote}\nAcute urinary tract infection.`,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-CLEAN',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve',
      approvedBy: 'coder-1',
    });
    assert.equal(staleRes.ok, false);
    assert.equal(staleRes.httpStatus, 409);

    // 4) Exact hash match + complete 1:1 verification allows clean approval (201)
    const approvedRes = submitWorkflowApproval(index, store, {
      workflowRunId: 'wf-clean-1',
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-CLEAN',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve',
      reviewerNotes: 'Verified against chart.',
      approvedBy: 'coder-1',
    });
    assert.equal(approvedRes.ok, true);
    assert.equal(approvedRes.httpStatus, 201);
    assert.equal(approvedRes.approval?.outcome, 'approved');
    assert.equal(approvedRes.approval?.caseHash, cleanHash);

    // 5) AI outage run blocks clean approve and requires 20+ char override rationale
    const outageAi = {
      provider: 'gemini' as const,
      model: 'gemini-helium',
      status: 'unavailable' as const,
      codeVerifications: [],
      issues: [],
      suggestions: [],
      findings: [],
      limitations: ['Simulated outage'],
      elapsedMs: 50,
    };
    const outageAudit = evaluateClientAuditor({
      jurisdiction: 'US',
      codes: coding.codes,
      tabularValidationIssues: coding.tabularValidationIssues,
      clinicianQueryCount: coding.clinicianQueries.length,
      aiResult: outageAi,
    });
    store.saveRun({
      workflowRunId: 'wf-outage-1',
      caseHash: cleanHash,
      patientRef: 'SYN-OUTAGE',
      jurisdiction: 'US',
      serviceDate,
      createdAt: new Date().toISOString(),
      createdBy: 'coder-1',
      coding,
      aiAnalysis: outageAi,
      clientAudit: outageAudit,
      approvalPolicy: evaluateApprovalPolicy({
        jurisdiction: 'US',
        codes: coding.codes,
        tabularValidationIssues: coding.tabularValidationIssues,
        clientAudit: outageAudit,
      }),
    });

    const shortOverride = submitWorkflowApproval(index, store, {
      workflowRunId: 'wf-outage-1',
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-OUTAGE',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve_with_override',
      overrideReason: 'too short',
      approvedBy: 'lead-coder',
    });
    assert.equal(shortOverride.ok, false);
    assert.equal(shortOverride.httpStatus, 400);

    const validOverride = submitWorkflowApproval(index, store, {
      workflowRunId: 'wf-outage-1',
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-OUTAGE',
      sourceType: 'text',
      pageCount: 1,
      decision: 'approve_with_override',
      overrideReason: 'Gemini outage verified; manually audited I10 and E78.5 against source PDF.',
      approvedBy: 'lead-coder',
    });
    assert.equal(validOverride.ok, true);
    assert.equal(validOverride.approval?.outcome, 'approved_with_override');
    assert.ok((validOverride.approval?.blockerReasons.length ?? 0) >= 1);

    // 6) Reject decision records cleanly
    const rejRes = submitWorkflowApproval(index, store, {
      noteText: cleanNote,
      jurisdiction: 'US',
      serviceDate,
      patientRef: 'SYN-REJ',
      sourceType: 'text',
      pageCount: 1,
      decision: 'reject',
      reviewerNotes: 'Returned for clinician signature.',
      approvedBy: 'coder-2',
    });
    assert.equal(rejRes.ok, true);
    assert.equal(rejRes.approval?.outcome, 'rejected');

    // 7) Fresh store reloaded from disk retains all 3 audit records
    const reloaded = new WorkflowStore(tmpDir);
    assert.equal(reloaded.listApprovals().length, 3);
    assert.deepEqual(
      reloaded.listApprovals().map((a) => a.outcome),
      ['rejected', 'approved_with_override', 'approved'],
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('evidence traceability engine verifies verbatim quotes, rejects missing/fabricated quotes, and gates Client Auditor', async () => {
  const { verifyDiagnosisEvidence, verifyQuoteInNote } = await import('./evidence.ts');
  const { evaluateClientAuditor } = await import('./auditor.ts');

  const note = [
    'Assessment:',
    'Essential hypertension.',
    'Chronic systolic heart failure.',
  ].join('\n');

  const good = verifyDiagnosisEvidence(note, 'Essential hypertension. · Chronic systolic heart failure.');
  assert.equal(good.status, 'verified');
  assert.equal(good.verified, true);
  assert.equal(good.segments.length, 2);

  const partial = verifyDiagnosisEvidence(note, 'Essential hypertension. · Fabricated undocumented phrase.');
  assert.equal(partial.status, 'partial');
  assert.equal(partial.verified, false);
  assert.ok(partial.issues.length >= 1);

  const missing = verifyDiagnosisEvidence(note, '');
  assert.equal(missing.status, 'missing_evidence');
  assert.equal(missing.verified, false);

  assert.equal(verifyQuoteInNote(note, 'Chronic systolic heart failure'), true);
  assert.equal(verifyQuoteInNote(note, 'Acute renal failure stage 5'), false);

  // Missing local evidence MUST force review_queries (never 'ready')
  const missingEvAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: [{ code: 'I10', billable: true, evidenceStatus: 'missing_evidence' }],
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: {
      status: 'completed',
      codeVerifications: [
        { code: 'I10', verdict: 'supported', reason: 'ok', evidenceQuote: 'Essential hypertension.', suggestion: '', quoteVerified: true },
      ],
      issues: [],
    },
  });
  assert.equal(missingEvAudit.status, 'review_queries');
  assert.equal(missingEvAudit.canSignOffCleanly, false);
  assert.equal(missingEvAudit.evidenceSummary.missing, 1);

  // Fabricated AI quote (quoteVerified: false) MUST force review_queries even if AI said 'supported'
  const badAiQuoteAudit = evaluateClientAuditor({
    jurisdiction: 'US',
    codes: [{ code: 'I10', billable: true, evidenceStatus: 'verified' }],
    tabularValidationIssues: [],
    clinicianQueryCount: 0,
    aiResult: {
      status: 'completed',
      codeVerifications: [
        { code: 'I10', verdict: 'supported', reason: 'ok', evidenceQuote: 'Not in note', suggestion: '', quoteVerified: false },
      ],
      issues: [],
    },
  });
  assert.equal(badAiQuoteAudit.status, 'review_queries');
  assert.equal(badAiQuoteAudit.canSignOffCleanly, false);
});

test('expanded 16-case benchmark achieves 100% precision, recall, trap avoidance, evidence traceability, and secondary-only Z86/Z96 guard', async () => {
  const { SYNTHETIC_BENCHMARK_CASES } = await import('./benchmark.ts');
  const summary = runBenchmarkSuite(index);
  assert.equal(summary.caseCount, 16);
  assert.equal(summary.microPrecision, 100, JSON.stringify(summary.cases.filter((c) => c.falsePositives.length > 0), null, 2));
  assert.equal(summary.microRecall, 100, JSON.stringify(summary.cases.filter((c) => c.falseNegatives.length > 0), null, 2));
  assert.equal(summary.safetyPassed, summary.safetyTotal, JSON.stringify(summary.cases.filter((c) => c.safetyTrapsHit.length > 0), null, 2));
  assert.equal(summary.evidenceTraceabilityRate, 100);
  assert.ok(summary.scopeNotice.includes('NOT establish real-world clinical accuracy'));

  for (const c of SYNTHETIC_BENCHMARK_CASES) {
    const out = runFullCodingPipeline(index, {
      noteText: c.noteText,
      jurisdiction: 'US',
      serviceDate: '2026-10-15',
      patientRef: c.id.toUpperCase(),
    });
    if (c.requirePrimaryNull) {
      assert.equal(out.pdgmAnalysis.primaryCode, null, `${c.id} must NOT assign a secondary-only Z-code as M1021 Primary`);
    }
    if (c.requireQuestionableWarning) {
      assert.equal(out.pdgmAnalysis.questionableEncounterWarning, true, `${c.id} must flag questionableEncounterWarning`);
    }
  }
});

