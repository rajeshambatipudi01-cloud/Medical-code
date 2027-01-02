import 'dotenv/config';
import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import { createServer as createHttpServer } from 'node:http';
import { Icd10CmIndex } from './server/icdIndex.ts';
import { runFullCodingPipeline } from './server/pipeline.ts';
import { MAX_BULK_CHARTS, runBulkCodingPipeline, type BulkChartInput } from './server/bulkPipeline.ts';
import { runBenchmarkSuite } from './server/benchmark.ts';
import { analyzeClinicalDocumentWithAi, chatWithClinicalAi, type AiChatInputMessage, type LocalCodeContextItem } from './server/clinicalAi.ts';
import type { TabularValidationIssue } from './server/icdIndexCore.ts';
import { AuthManager } from './server/auth.ts';
import { calculateEmEstimate, type MdmLevel } from './server/emCalculator.ts';
import { fetchWhoAccessToken, fetchWhoEntityDetails, getWhoClientConfig, isWhoOauthConfigured } from './server/whoIcd11.ts';
import {
  WorkflowStore,
  executeReviewWorkflow,
  submitWorkflowApproval,
  type ApprovalDecision,
} from './server/workflowStore.ts';

const PORT = Number(process.env.PORT ?? 3000);
const HOST = process.env.HOST ?? '0.0.0.0';
const rootDir = import.meta.dirname;
const isProd = process.env.NODE_ENV === 'production';

const VALID_MDM_LEVELS = new Set<MdmLevel>(['straightforward', 'low', 'moderate', 'high']);

async function startServer() {
  console.log('Loading CDC FY2027 ICD-10-CM index...');
  const t0 = Date.now();
  const dataDir = path.join(rootDir, 'data');
  const icdIndex = new Icd10CmIndex(dataDir);
  const auth = new AuthManager(dataDir);
  const workflowStore = new WorkflowStore(dataDir);
  console.log(
    `Loaded ${icdIndex.totalRecords.toLocaleString()} official FY2027 ICD-10-CM records (${icdIndex.billableRecords.toLocaleString()} billable, ${icdIndex.rulesCount.toLocaleString()} rules) in ${Date.now() - t0}ms`,
  );

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });
  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use(express.json({ limit: '5mb' }));

  // Lightweight public health check for Docker / load balancers (no secrets or PII)
  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      release: icdIndex.manifest.release,
      totalRecords: icdIndex.totalRecords,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  // --- Auth Endpoints ---
  app.get('/api/auth/me', (req, res) => {
    res.json(auth.getStatus(req));
  });

  app.post('/api/auth/setup', auth.requireCsrf, async (req, res) => {
    if (!auth.isSetupRequired()) {
      res.status(409).json({ error: 'Admin account is already set up. Please sign in.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username : 'admin';
    const password = typeof body.password === 'string' ? body.password : '';
    try {
      const created = await auth.setupInitialAdmin(username, password);
      const { rawToken, expiresAt } = auth.createSession(created.username);
      auth.emitSessionCookie(res, rawToken);
      res.status(201).json({
        authenticated: true,
        setupRequired: false,
        envConfigured: false,
        username: created.username,
        expiresAt,
        minPasswordLength: auth.getStatus(req).minPasswordLength,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to create admin account.' });
    }
  });

  app.post('/api/auth/login', auth.requireCsrf, async (req, res) => {
    const rate = auth.checkRateLimit(req);
    if (!rate.allowed) {
      res.status(429).json({ error: `Too many failed attempts. Please wait ${rate.retryAfterSec} seconds.` });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const username = typeof body.username === 'string' ? body.username : '';
    const password = typeof body.password === 'string' ? body.password : '';
    if (!username.trim() || !password) {
      res.status(400).json({ error: 'Username and password are required.' });
      return;
    }
    const verifiedUser = await auth.verifyCredentials(username, password);
    if (!verifiedUser) {
      auth.recordFailure(req);
      res.status(401).json({ error: 'Invalid username or password.' });
      return;
    }
    auth.clearFailures(req);
    const { rawToken, expiresAt } = auth.createSession(verifiedUser);
    auth.emitSessionCookie(res, rawToken);
    res.json({
      authenticated: true,
      setupRequired: false,
      envConfigured: auth.isEnvConfigured(),
      username: verifiedUser,
      expiresAt,
      minPasswordLength: auth.getStatus(req).minPasswordLength,
    });
  });

  app.post('/api/auth/logout', auth.requireCsrf, (req, res) => {
    auth.destroySession(req);
    auth.clearSessionCookie(res);
    res.json({ ok: true });
  });

  app.post('/api/auth/password', auth.requireAuth, async (req, res) => {
    const session = (req as express.Request & { authSession?: { username: string } }).authSession;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    try {
      await auth.changePassword(session?.username ?? 'admin', currentPassword, newPassword);
      const { rawToken, expiresAt } = auth.createSession(session?.username ?? 'admin');
      auth.emitSessionCookie(res, rawToken);
      res.json({ ok: true, expiresAt });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Unable to update password.' });
    }
  });

  // --- Protected Coding & Reference Endpoints ---
  app.get('/api/meta', auth.requireAuth, (_req, res) => {
    res.json({
      release: icdIndex.manifest.release,
      codeSystem: icdIndex.codeSystem,
      publisher: icdIndex.manifest.publisher,
      effectiveFrom: icdIndex.manifest.effectiveFrom,
      effectiveTo: icdIndex.manifest.effectiveTo,
      orderFileSha256: icdIndex.manifest.orderFileSha256,
      tabularXmlSha256: icdIndex.manifest.tabularXmlSha256,
      totalRecords: icdIndex.totalRecords,
      billableRecords: icdIndex.billableRecords,
      headerRecords: icdIndex.headerRecords,
      codesWithRules: icdIndex.rulesCount,
      chapters: icdIndex.chapters,
      aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
      aiModel: process.env.CLINICAL_AI_MODEL?.trim() || 'gemini-helium',
      whoConfigured: isWhoOauthConfigured(),
    });
  });

  app.post('/api/code', auth.requireAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const patientRef = typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART';
    const sourceType = body.sourceType === 'pdf' || body.sourceType === 'ocr' ? body.sourceType : 'text';
    const pageCount =
      typeof body.pageCount === 'number' && Number.isFinite(body.pageCount)
        ? Math.max(1, Math.min(200, Math.round(body.pageCount)))
        : 1;

    if (!noteText.trim()) {
      res.status(400).json({ error: 'Please enter or upload clinical note text before running coding.' });
      return;
    }

    const result = runFullCodingPipeline(icdIndex, {
      noteText: noteText.slice(0, 150_000),
      jurisdiction,
      serviceDate,
      patientRef,
      sourceType,
      pageCount,
    });
    res.json(result);
  });

  app.post('/api/code/bulk', auth.requireAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawItems = Array.isArray(body.items) ? body.items : [];
    if (rawItems.length === 0) {
      res.status(400).json({ error: 'Provide at least one chart in items[] to run bulk coding.' });
      return;
    }
    if (rawItems.length > MAX_BULK_CHARTS) {
      res.status(400).json({ error: `Bulk request exceeds maximum of ${MAX_BULK_CHARTS} charts per call.` });
      return;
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

    res.json(runBulkCodingPipeline(icdIndex, items, { jurisdiction, defaultServiceDate }));
  });

  // --- Unified 4-Stage Workflow Endpoints (Local Coding → Gemini Verify → Fail-Closed Auditor → Human Approval) ---
  app.post('/api/workflow/run', auth.requireAuth, async (req, res) => {
    const session = (req as express.Request & { authSession?: { username: string } }).authSession;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const patientRef = typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART';
    const sourceType = body.sourceType === 'pdf' || body.sourceType === 'ocr' ? body.sourceType : 'text';
    const pageCount =
      typeof body.pageCount === 'number' && Number.isFinite(body.pageCount)
        ? Math.max(1, Math.min(200, Math.round(body.pageCount)))
        : 1;

    if (!noteText.trim()) {
      res.status(400).json({ error: 'Please enter or upload clinical note text before running the review workflow.' });
      return;
    }

    const run = await executeReviewWorkflow(icdIndex, workflowStore, {
      noteText: noteText.slice(0, 150_000),
      jurisdiction,
      serviceDate,
      patientRef,
      sourceType,
      pageCount,
      createdBy: session?.username ?? 'coder',
    });
    res.json(run);
  });

  app.post('/api/workflow/approve', auth.requireAuth, (req, res) => {
    const session = (req as express.Request & { authSession?: { username: string } }).authSession;
    const body = (req.body ?? {}) as Record<string, unknown>;
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const serviceDate =
      typeof body.serviceDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.serviceDate)
        ? body.serviceDate
        : new Date().toISOString().slice(0, 10);
    const patientRef = typeof body.patientRef === 'string' ? body.patientRef.slice(0, 60) : 'SYN-CHART';
    const sourceType = body.sourceType === 'pdf' || body.sourceType === 'ocr' ? body.sourceType : 'text';
    const pageCount =
      typeof body.pageCount === 'number' && Number.isFinite(body.pageCount)
        ? Math.max(1, Math.min(200, Math.round(body.pageCount)))
        : 1;
    const workflowRunId = typeof body.workflowRunId === 'string' && body.workflowRunId.trim() ? body.workflowRunId.trim() : undefined;
    const rawDecision = body.decision;
    const decision: ApprovalDecision | null =
      rawDecision === 'approve' || rawDecision === 'approve_with_override' || rawDecision === 'reject'
        ? rawDecision
        : null;
    const overrideReason = typeof body.overrideReason === 'string' ? body.overrideReason : undefined;
    const reviewerNotes = typeof body.reviewerNotes === 'string' ? body.reviewerNotes : undefined;

    if (!noteText.trim()) {
      res.status(400).json({ error: 'Clinical note text is required to record human approval.' });
      return;
    }
    if (!decision) {
      res.status(400).json({ error: 'Invalid approval decision. Expected approve, approve_with_override, or reject.' });
      return;
    }

    const outcome = submitWorkflowApproval(icdIndex, workflowStore, {
      workflowRunId,
      noteText: noteText.slice(0, 150_000),
      jurisdiction,
      serviceDate,
      patientRef,
      sourceType,
      pageCount,
      decision,
      overrideReason,
      reviewerNotes,
      approvedBy: session?.username ?? 'coder',
    });

    if (!outcome.ok) {
      res.status(outcome.httpStatus).json({
        error: outcome.error,
        clientAudit: outcome.clientAudit,
        approvalPolicy: outcome.approvalPolicy,
      });
      return;
    }

    res.status(outcome.httpStatus).json({
      approval: outcome.approval,
      clientAudit: outcome.clientAudit,
      approvalPolicy: outcome.approvalPolicy,
    });
  });

  app.get('/api/workflow/approvals', auth.requireAuth, (_req, res) => {
    res.json({ approvals: workflowStore.listApprovals() });
  });

  app.delete('/api/workflow/approvals/:id', auth.requireAuth, (req, res) => {
    const id = String(req.params.id ?? '');
    if (!id || !workflowStore.deleteApproval(id)) {
      res.status(404).json({ error: 'Approval record not found.' });
      return;
    }
    res.json({ ok: true });
  });

  app.post('/api/workflow/approvals/clear', auth.requireAuth, (_req, res) => {
    workflowStore.clearApprovals();
    res.json({ ok: true });
  });

  app.post('/api/ai/analyze', auth.requireAuth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const localDescriptions = Array.isArray(body.localDescriptions)
      ? body.localDescriptions.filter((x): x is string => typeof x === 'string').slice(0, 100)
      : [];
    const localCodes: LocalCodeContextItem[] = Array.isArray(body.localCodes)
      ? body.localCodes
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 60)
          .filter((x) => typeof x.code === 'string' && typeof x.description === 'string')
          .map((x) => ({
            code: String(x.code),
            description: String(x.description),
            role: typeof x.role === 'string' ? x.role : undefined,
            method: typeof x.method === 'string' ? x.method : undefined,
            verbatimQuote: typeof x.verbatimQuote === 'string' ? x.verbatimQuote : undefined,
            rationale: typeof x.rationale === 'string' ? x.rationale : undefined,
          }))
      : [];
    const tabularIssues: TabularValidationIssue[] = Array.isArray(body.tabularIssues)
      ? body.tabularIssues
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 40)
          .filter((x) => typeof x.code === 'string' && typeof x.message === 'string')
          .map((x, idx) => ({
            id: typeof x.id === 'string' ? x.id : `ti-${idx}`,
            code: String(x.code),
            relatedCode: typeof x.relatedCode === 'string' ? x.relatedCode : undefined,
            severity: x.severity === 'error' || x.severity === 'warning' ? x.severity : 'info',
            ruleType:
              x.ruleType === 'Excludes1' || x.ruleType === 'CodeFirst' || x.ruleType === 'UseAdditionalCode'
                ? x.ruleType
                : 'CodeAlso',
            message: String(x.message),
          }))
      : [];

    if (!noteText.trim()) {
      res.status(400).json({ error: 'Clinical note text is required for AI evidence verification.' });
      return;
    }

    const analysis = await analyzeClinicalDocumentWithAi(noteText, {
      localDescriptions,
      localCodes,
      tabularIssues,
      jurisdiction,
      icdIndex,
    });
    res.json(analysis);
  });

  app.post('/api/ai/chat', auth.requireAuth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const noteText = typeof body.noteText === 'string' ? body.noteText : '';
    const jurisdiction = body.jurisdiction === 'IN' ? 'IN' : 'US';
    const auditSummary = typeof body.auditSummary === 'string' ? body.auditSummary : undefined;

    const rawMessages = Array.isArray(body.messages) ? body.messages : [];
    const messages: AiChatInputMessage[] = rawMessages
      .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
      .filter((x) => (x.role === 'user' || x.role === 'assistant') && typeof x.content === 'string')
      .slice(-16)
      .map((x) => ({
        role: x.role as 'user' | 'assistant',
        content: String(x.content),
      }));

    const localCodes: LocalCodeContextItem[] = Array.isArray(body.localCodes)
      ? body.localCodes
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 60)
          .filter((x) => typeof x.code === 'string' && typeof x.description === 'string')
          .map((x) => ({
            code: String(x.code),
            description: String(x.description),
            role: typeof x.role === 'string' ? x.role : undefined,
            method: typeof x.method === 'string' ? x.method : undefined,
            verbatimQuote: typeof x.verbatimQuote === 'string' ? x.verbatimQuote : undefined,
            rationale: typeof x.rationale === 'string' ? x.rationale : undefined,
          }))
      : [];

    const tabularIssues: TabularValidationIssue[] = Array.isArray(body.tabularIssues)
      ? body.tabularIssues
          .filter((x): x is Record<string, unknown> => Boolean(x) && typeof x === 'object')
          .slice(0, 40)
          .filter((x) => typeof x.code === 'string' && typeof x.message === 'string')
          .map((x, idx) => ({
            id: typeof x.id === 'string' ? x.id : `ti-${idx}`,
            code: String(x.code),
            relatedCode: typeof x.relatedCode === 'string' ? x.relatedCode : undefined,
            severity: x.severity === 'error' || x.severity === 'warning' ? x.severity : 'info',
            ruleType:
              x.ruleType === 'Excludes1' || x.ruleType === 'CodeFirst' || x.ruleType === 'UseAdditionalCode'
                ? x.ruleType
                : 'CodeAlso',
            message: String(x.message),
          }))
      : [];

    if (!noteText.trim()) {
      res.status(400).json({ error: 'Load or paste a clinical note before starting chart chat.' });
      return;
    }
    if (messages.length === 0 || messages[messages.length - 1].role !== 'user') {
      res.status(400).json({ error: 'Enter a question for the AI coding assistant.' });
      return;
    }

    const response = await chatWithClinicalAi({
      noteText,
      messages,
      localCodes,
      tabularIssues,
      auditSummary,
      jurisdiction,
      icdIndex,
    });
    res.json(response);
  });

  app.get('/api/search', auth.requireAuth, (req, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    const billableOnly = req.query.billableOnly === 'true';
    const chapter = typeof req.query.chapter === 'string' ? req.query.chapter : 'ALL';
    const limitRaw = Number(req.query.limit ?? 60);
    const limit = Number.isFinite(limitRaw) ? Math.max(1, Math.min(150, Math.round(limitRaw))) : 60;

    const results = icdIndex.search(q, { billableOnly, chapter, limit });
    res.json({ query: q, count: results.length, results });
  });

  app.get('/api/code/:code', auth.requireAuth, (req, res) => {
    const rawCode = String(req.params.code ?? '');
    const record = icdIndex.getByCode(rawCode);
    if (!record) {
      res.status(404).json({ error: 'Code not found in FY2027 ICD-10-CM index.' });
      return;
    }
    res.json({
      record,
      ancestors: icdIndex.getAncestors(record.code),
      children: icdIndex.getChildren(record.code),
      moreSpecificSiblings: icdIndex.getMoreSpecificSiblings(record.code),
      rules: icdIndex.getEffectiveRules(record.code),
    });
  });

  app.get('/api/benchmark', auth.requireAuth, (_req, res) => {
    res.json(runBenchmarkSuite(icdIndex));
  });

  app.post('/api/em', auth.requireAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const patientType = body.patientType === 'new' ? 'new' : 'established';
    const problems = VALID_MDM_LEVELS.has(body.problems as MdmLevel) ? (body.problems as MdmLevel) : 'low';
    const data = VALID_MDM_LEVELS.has(body.data as MdmLevel) ? (body.data as MdmLevel) : 'low';
    const risk = VALID_MDM_LEVELS.has(body.risk as MdmLevel) ? (body.risk as MdmLevel) : 'low';
    const totalMinutes =
      typeof body.totalMinutes === 'number' && Number.isFinite(body.totalMinutes)
        ? Math.max(0, Math.min(300, body.totalMinutes))
        : undefined;

    res.json(calculateEmEstimate({ patientType, problems, data, risk, totalMinutes }));
  });

  app.post('/api/validate-codes', auth.requireAuth, (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const rawCodes = Array.isArray(body.codes)
      ? body.codes.filter((x): x is string => typeof x === 'string').slice(0, 60)
      : [];
    if (rawCodes.length === 0) {
      res.status(400).json({ error: 'Provide at least one ICD-10-CM code to validate.' });
      return;
    }
    res.json(icdIndex.validateManualCodeSet(rawCodes));
  });

  // --- WHO ICD-11 Embedded Coding Tool Config & OAuth Token Proxy ---
  app.get('/api/who/config', auth.requireAuth, (_req, res) => {
    res.json(getWhoClientConfig());
  });

  app.get('/api/who/token', auth.requireAuth, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const token = await fetchWhoAccessToken();
      res.json({ token });
    } catch (err) {
      res.status(503).json({
        error: err instanceof Error ? err.message : 'Unable to obtain WHO ICD-11 access token.',
      });
    }
  });

  app.post('/api/who/entity', auth.requireAuth, async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const uri = typeof body.uri === 'string' ? body.uri : '';
    const language = typeof body.language === 'string' ? body.language : 'en';
    if (!uri.trim()) {
      res.status(400).json({ error: 'WHO ICD-11 entity URI is required.' });
      return;
    }
    try {
      const details = await fetchWhoEntityDetails(uri, language);
      res.json(details);
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Unable to load WHO ICD-11 entity details.';
      const status = /disallowed|invalid/i.test(message) ? 400 : 502;
      res.status(status).json({ error: message });
    }
  });

  // Static vs Vite dev middleware
  if (isProd && fs.existsSync(path.join(rootDir, 'dist'))) {
    app.use(
      express.static(path.join(rootDir, 'dist'), {
        index: false,
        maxAge: '1y',
        immutable: true,
        setHeaders: (res, filePath) => {
          if (filePath.endsWith('.html')) {
            res.setHeader('Cache-Control', 'no-cache');
          }
        },
      }),
    );
    app.get(/^(?!\/api).*/, (_req, res) => {
      res.setHeader('Cache-Control', 'no-cache');
      res.sendFile(path.join(rootDir, 'dist', 'index.html'));
    });
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  // Global error handler — avoids leaking stack traces in production responses
  app.use((err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const statusCandidate = (err as { status?: number; type?: string })?.status;
    if ((err as { type?: string })?.type === 'entity.parse.failed' || statusCandidate === 400) {
      res.status(400).json({ error: 'Invalid JSON request body.' });
      return;
    }
    if (statusCandidate === 413) {
      res.status(413).json({ error: 'Request payload exceeds the 5 MB limit.' });
      return;
    }
    console.error('Unhandled API error:', err instanceof Error ? err.message : 'Unknown error');
    res.status(500).json({ error: 'An unexpected server error occurred.' });
  });

  const httpServer = createHttpServer(app);
  httpServer.on('error', (err) => {
    console.error('Server error:', err);
  });

  httpServer.listen(PORT, HOST, () => {
    console.log(`Homecare Coding Workbench listening on http://localhost:${PORT}`);
  });

  const shutdown = () => {
    httpServer.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);
}

startServer().catch((err) => {
  console.error('Failed to start server:', err);
  process.exit(1);
});
