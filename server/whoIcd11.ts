import { extractEvidenceFromText } from './extractor.ts';
import type { PipelineResult, PipelineCodeRow, AuditorCheckItem, ClinicianQuery } from './pipeline.ts';

const WHO_TOKEN_URL = 'https://icdaccessmanagement.who.int/connect/token';
const WHO_API_ORIGIN = 'https://id.who.int';
const RELEASE_PATTERN = /^\d{4}-\d{2}$/;

interface TokenCache {
  accessToken: string;
  expiresAtMs: number;
}

let cachedToken: TokenCache | null = null;

export interface WhoIcd11Status {
  configured: boolean;
  mode: 'docker_local' | 'who_cloud' | 'unconfigured';
  releaseId: string;
  endpoint: string;
  nationalProfileValidated: false;
  note: string;
}

export interface WhoIcd11SearchHit {
  code: string;
  title: string;
  uri: string;
  score: number;
  chapter: string | null;
}

export interface WhoIcd11AutocodeResult {
  releaseId: string;
  searchText: string;
  theCode: string | null;
  matchingText: string | null;
  matchLevel: string | null;
  score: number | null;
  foundationUri: string | null;
  linearizationUri: string | null;
}

export interface WhoIcd11CodeInfoResult {
  releaseId: string;
  code: string;
  stemId: string | null;
  simplifiedCode: string | null;
  isPostcoordinated: boolean;
  foundationUri: string | null;
  linearizationUri: string | null;
  errorMessage: string | null;
  rawSummary: Array<{ label: string; value: string }>;
}

const ICD11_CODE_PATTERN = /^[A-Za-z0-9.&\-_/]{1,80}$/;

function getValidatedReleaseId(): string {
  const raw = (process.env.WHO_ICD_RELEASE ?? '2026-01').trim();
  return RELEASE_PATTERN.test(raw) ? raw : '2026-01';
}

function stripMarkup(input: unknown): string {
  if (typeof input !== 'string') return '';
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

const BLOCKED_METADATA_HOSTS = new Set([
  '169.254.169.254',
  'metadata.google.internal',
  'metadata',
  'fd00:ec2::254',
]);

function getCustomBaseUrl(): string | null {
  const raw = (process.env.WHO_ICD_BASE_URL ?? '').trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.username || parsed.password) return null;
    const host = parsed.hostname.toLowerCase();
    if (BLOCKED_METADATA_HOSTS.has(host)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export interface WhoIcd11HealthResult {
  ok: boolean;
  mode: 'docker_local' | 'who_cloud' | 'unconfigured';
  releaseId: string;
  endpoint: string;
  latencyMs: number | null;
  message: string;
}

export function getWhoIcd11EctConfig(): { apiServerUrl: string; apiSecured: boolean; mode: WhoIcd11Status['mode'] } {
  const customBase = getCustomBaseUrl();
  if (customBase) return { apiServerUrl: customBase, apiSecured: false, mode: 'docker_local' };
  const hasCloudCredentials = Boolean(
    (process.env.WHO_ICD_CLIENT_ID ?? '').trim() &&
    (process.env.WHO_ICD_CLIENT_SECRET ?? '').trim(),
  );
  if (hasCloudCredentials) return { apiServerUrl: WHO_API_ORIGIN, apiSecured: true, mode: 'who_cloud' };
  return {
    apiServerUrl: 'https://icd11restapi-developer-test.azurewebsites.net',
    apiSecured: false,
    mode: 'unconfigured',
  };
}

export function getWhoIcd11Status(): WhoIcd11Status {
  const customBase = getCustomBaseUrl();
  const clientId = (process.env.WHO_ICD_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.WHO_ICD_CLIENT_SECRET ?? '').trim();
  const releaseId = getValidatedReleaseId();

  if (customBase) {
    return {
      configured: true,
      mode: 'docker_local',
      releaseId,
      endpoint: `${customBase}/icd/release/11/${releaseId}/mms/search`,
      nationalProfileValidated: false,
      note: `Connected to self-hosted WHO ICD-11 Docker API (${customBase}, release ${releaseId}). India national/payer policy rules remain separate from US ICD-10-CM/PDGM.`,
    };
  }

  const configured = Boolean(clientId && clientSecret);
  return {
    configured,
    mode: configured ? 'who_cloud' : 'unconfigured',
    releaseId,
    endpoint: `${WHO_API_ORIGIN}/icd/release/11/${releaseId}/mms/search`,
    nationalProfileValidated: false,
    note: configured
      ? `WHO ICD-11 MMS API v2 configured (pinned release ${releaseId}). India national/payer policy rules remain separate from US ICD-10-CM/PDGM.`
      : 'Set either WHO_ICD_BASE_URL (for your whoicd/icd-api Docker container) or WHO_ICD_CLIENT_ID + WHO_ICD_CLIENT_SECRET (for WHO Cloud) in server Secrets. US ICD-10-CM codes are never substituted for India.',
  };
}

export async function getWhoIcd11AccessToken(): Promise<string> {
  const clientId = (process.env.WHO_ICD_CLIENT_ID ?? '').trim();
  const clientSecret = (process.env.WHO_ICD_CLIENT_SECRET ?? '').trim();
  if (!clientId || !clientSecret) {
    throw new Error('WHO ICD-11 API credentials are not configured on the server.');
  }

  if (cachedToken && cachedToken.expiresAtMs > Date.now() + 60_000) {
    return cachedToken.accessToken;
  }

  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'icdapi_access',
  });
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(WHO_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${basicAuth}`,
      },
      body: form.toString(),
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`WHO ICD-11 authentication failed (HTTP ${res.status}). Verify WHO_ICD_CLIENT_ID and WHO_ICD_CLIENT_SECRET.`);
    }
    const data = (await res.json()) as { access_token?: string; expires_in?: number };
    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw new Error('WHO ICD-11 authentication returned no access token.');
    }
    const expiresInSec = typeof data.expires_in === 'number' && data.expires_in > 120 ? data.expires_in : 3600;
    cachedToken = {
      accessToken: data.access_token,
      expiresAtMs: Date.now() + expiresInSec * 1000,
    };
    return cachedToken.accessToken;
  } finally {
    clearTimeout(timeout);
  }
}

async function buildWhoRequestContext(): Promise<{
  baseOrigin: string;
  releaseId: string;
  headers: Record<string, string>;
}> {
  const customBase = getCustomBaseUrl();
  const baseOrigin = customBase ?? WHO_API_ORIGIN;
  const releaseId = getValidatedReleaseId();
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': 'en',
    'API-Version': 'v2',
  };
  if (!customBase) {
    const token = await getWhoIcd11AccessToken();
    headers.Authorization = `Bearer ${token}`;
  }
  return { baseOrigin, releaseId, headers };
}

export async function searchWhoIcd11Mms(rawQuery: string, limit = 15): Promise<{
  releaseId: string;
  results: WhoIcd11SearchHit[];
}> {
  const q = rawQuery.trim().slice(0, 120);
  const releaseId = getValidatedReleaseId();
  if (!q) return { releaseId, results: [] };

  const { baseOrigin, headers } = await buildWhoRequestContext();

  const url = new URL(`/icd/release/11/${releaseId}/mms/search`, baseOrigin);
  url.searchParams.set('q', q);
  url.searchParams.set('flatResults', 'true');
  url.searchParams.set('useFlexisearch', 'true');
  url.searchParams.set('highlightingEnabled', 'false');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`WHO ICD-11 MMS search failed (HTTP ${res.status}).`);
    }
    const json = (await res.json()) as {
      destinationEntities?: Array<{
        theCode?: string;
        title?: string;
        id?: string;
        score?: number;
        chapter?: string;
      }>;
    };
    const entities = Array.isArray(json.destinationEntities) ? json.destinationEntities : [];
    const capped = Math.min(Math.max(limit, 1), 30);
    const results: WhoIcd11SearchHit[] = [];
    for (const ent of entities) {
      const code = stripMarkup(ent.theCode);
      const title = stripMarkup(ent.title);
      if (!code || !title) continue;
      const uriRaw = typeof ent.id === 'string' && ent.id.startsWith('http') ? ent.id : '';
      results.push({
        code,
        title,
        uri: uriRaw,
        score: typeof ent.score === 'number' ? Math.round(ent.score * 100) / 100 : 0,
        chapter: ent.chapter ? stripMarkup(ent.chapter) : null,
      });
      if (results.length >= capped) break;
    }
    return { releaseId, results };
  } finally {
    clearTimeout(timeout);
  }
}

export async function autocodeWhoIcd11Mms(rawText: string): Promise<WhoIcd11AutocodeResult> {
  const searchText = rawText.trim().slice(0, 200);
  const releaseId = getValidatedReleaseId();
  if (!searchText) {
    return {
      releaseId,
      searchText: '',
      theCode: null,
      matchingText: null,
      matchLevel: null,
      score: null,
      foundationUri: null,
      linearizationUri: null,
    };
  }

  const { baseOrigin, headers } = await buildWhoRequestContext();
  const url = new URL(`/icd/release/11/${releaseId}/mms/autocode`, baseOrigin);
  url.searchParams.set('searchText', searchText);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`WHO ICD-11 MMS autocode failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as {
      theCode?: string;
      matchingText?: string;
      matchLevel?: string | number;
      matchScore?: number;
      score?: number;
      foundationURI?: string;
      foundationUri?: string;
      linearizationURI?: string;
      linearizationUri?: string;
    };
    const theCode = stripMarkup(data.theCode) || null;
    const matchingText = stripMarkup(data.matchingText) || null;
    const matchLevelRaw = data.matchLevel;
    const matchLevel =
      typeof matchLevelRaw === 'string'
        ? stripMarkup(matchLevelRaw) || null
        : typeof matchLevelRaw === 'number'
          ? String(matchLevelRaw)
          : null;
    const rawScore = typeof data.matchScore === 'number' ? data.matchScore : typeof data.score === 'number' ? data.score : null;
    const fUri = typeof data.foundationURI === 'string' ? data.foundationURI : typeof data.foundationUri === 'string' ? data.foundationUri : '';
    const lUri = typeof data.linearizationURI === 'string' ? data.linearizationURI : typeof data.linearizationUri === 'string' ? data.linearizationUri : '';

    return {
      releaseId,
      searchText,
      theCode,
      matchingText,
      matchLevel,
      score: rawScore !== null ? Math.round(rawScore * 100) / 100 : null,
      foundationUri: fUri.startsWith('http') ? fUri : null,
      linearizationUri: lUri.startsWith('http') ? lUri : null,
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function getWhoIcd11CodeInfo(rawCode: string): Promise<{
  status: number;
  result: WhoIcd11CodeInfoResult;
}> {
  const code = rawCode.trim().toUpperCase();
  if (!ICD11_CODE_PATTERN.test(code) || code.includes('..')) {
    throw new Error('Invalid ICD-11 code format. Use letters, digits, dots, hyphens, &, or / (max 80 chars).');
  }

  const { baseOrigin, releaseId, headers } = await buildWhoRequestContext();
  const url = new URL(`/icd/release/11/${releaseId}/mms/codeinfo/${encodeURIComponent(code)}`, baseOrigin);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  try {
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    if (res.status === 404) {
      return {
        status: 404,
        result: {
          releaseId,
          code,
          stemId: null,
          simplifiedCode: null,
          isPostcoordinated: code.includes('&') || code.includes('/'),
          foundationUri: null,
          linearizationUri: null,
          errorMessage: `Code ${code} was not found in WHO ICD-11 MMS release ${releaseId}.`,
          rawSummary: [],
        },
      };
    }
    if (!res.ok) {
      throw new Error(`WHO ICD-11 MMS codeinfo failed (HTTP ${res.status}).`);
    }
    const data = (await res.json()) as Record<string, unknown>;
    const stemId = typeof data.stemId === 'string' && data.stemId.startsWith('http') ? data.stemId : null;
    const simplifiedCode = stripMarkup(data.simplifiedCode) || null;
    const fUriRaw = typeof data.foundationUri === 'string' ? data.foundationUri : typeof data.foundationURI === 'string' ? data.foundationURI : '';
    const lUriRaw = typeof data.linearizationUri === 'string' ? data.linearizationUri : typeof data.linearizationURI === 'string' ? data.linearizationURI : '';
    const errorMessage = stripMarkup(data.errorMessage) || null;
    const resolvedCode = stripMarkup(data.code) || code;

    const rawSummary: Array<{ label: string; value: string }> = [];
    for (const [key, val] of Object.entries(data)) {
      if (['code', 'stemId', 'simplifiedCode', 'foundationUri', 'foundationURI', 'linearizationUri', 'linearizationURI', 'errorMessage'].includes(key)) {
        continue;
      }
      if (typeof val === 'string' && val.trim()) {
        rawSummary.push({ label: key, value: stripMarkup(val) });
      } else if (Array.isArray(val) && val.length > 0) {
        rawSummary.push({ label: key, value: `${val.length} item(s)` });
      } else if (typeof val === 'number' || typeof val === 'boolean') {
        rawSummary.push({ label: key, value: String(val) });
      }
      if (rawSummary.length >= 10) break;
    }

    return {
      status: 200,
      result: {
        releaseId,
        code: resolvedCode,
        stemId,
        simplifiedCode,
        isPostcoordinated: resolvedCode.includes('&') || resolvedCode.includes('/') || (Boolean(simplifiedCode) && simplifiedCode !== resolvedCode),
        foundationUri: fUriRaw.startsWith('http') ? fUriRaw : null,
        linearizationUri: lUriRaw.startsWith('http') ? lUriRaw : null,
        errorMessage,
        rawSummary,
      },
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function checkWhoIcd11Health(): Promise<WhoIcd11HealthResult> {
  const status = getWhoIcd11Status();
  if (!status.configured) {
    return {
      ok: false,
      mode: 'unconfigured',
      releaseId: status.releaseId,
      endpoint: status.endpoint,
      latencyMs: null,
      message: status.note,
    };
  }

  const customBase = getCustomBaseUrl();
  const baseOrigin = customBase ?? WHO_API_ORIGIN;
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': 'en',
    'API-Version': 'v2',
  };

  const startedAt = Date.now();
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 5000);
  try {
    if (!customBase) {
      const token = await getWhoIcd11AccessToken();
      headers.Authorization = `Bearer ${token}`;
    }
    const url = new URL(`/icd/release/11/${status.releaseId}/mms`, baseOrigin);
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: controller.signal,
    });
    const latencyMs = Date.now() - startedAt;
    if (!res.ok) {
      return {
        ok: false,
        mode: status.mode,
        releaseId: status.releaseId,
        endpoint: url.toString(),
        latencyMs,
        message: `Connected to host, but WHO ICD-11 returned HTTP ${res.status}. Verify the container includes release ${status.releaseId}_en.`,
      };
    }
    return {
      ok: true,
      mode: status.mode,
      releaseId: status.releaseId,
      endpoint: url.toString(),
      latencyMs,
      message: `Live connection verified (${status.mode === 'docker_local' ? 'Docker' : 'WHO Cloud'}, release ${status.releaseId}, ${latencyMs} ms).`,
    };
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    return {
      ok: false,
      mode: status.mode,
      releaseId: status.releaseId,
      endpoint: status.endpoint,
      latencyMs,
      message:
        err instanceof Error && err.name === 'AbortError'
          ? 'Connection timed out after 5s. Ensure the whoicd/icd-api container is running and reachable from this server.'
          : err instanceof Error
            ? `Could not reach WHO ICD-11 server: ${err.message}`
            : 'Could not reach WHO ICD-11 server.',
    };
  } finally {
    clearTimeout(timeout);
  }
}

export async function runIndiaIcd11Pipeline(options: {
  noteText: string;
  serviceDate: string;
  patientRef?: string;
  sourceType?: 'text' | 'pdf';
  pageCount?: number;
}): Promise<PipelineResult> {
  const {
    noteText,
    serviceDate,
    patientRef = 'SYN-IN',
    sourceType = 'text',
    pageCount = 1,
  } = options;

  const status = getWhoIcd11Status();
  const evidence = extractEvidenceFromText(noteText, 'expanded_homecare');
  const conditions = evidence.filter((e) => e.category === 'condition_candidate');

  if (!status.configured) {
    return {
      jurisdiction: 'IN',
      serviceDate,
      codeSystem: 'ICD-11 MMS',
      release: `Unconfigured (target ${status.releaseId})`,
      sourceType,
      pageCount,
      auditorStatus: 'BLOCKED',
      auditorSummary:
        'India WHO ICD-11 MMS server is not connected yet. Set WHO_ICD_BASE_URL to your running whoicd/icd-api Docker server (or add WHO_ICD_CLIENT_ID / WHO_ICD_CLIENT_SECRET) in Settings -> Secrets. US ICD-10-CM codes are strictly isolated and never substituted for India.',
      auditorChecks: [
        {
          id: 'who-credentials',
          label: 'WHO ICD-11 MMS API v2 connection',
          status: 'fail',
          detail:
            'Set WHO_ICD_BASE_URL (for your whoicd/icd-api Docker container) or WHO_ICD_CLIENT_ID + WHO_ICD_CLIENT_SECRET, plus optional WHO_ICD_RELEASE (e.g. 2026-01), in Settings -> Secrets.',
        },
        {
          id: 'jurisdiction-isolation',
          label: 'US / India jurisdiction isolation',
          status: 'pass',
          detail: 'US ICD-10-CM FY2027 codes were strictly withheld from this India chart.',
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
  const clinicianQueries: ClinicianQuery[] = [];
  const selected = new Map<string, PipelineCodeRow>();

  const activeConditions = [];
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
      if (isUncertain) {
        clinicianQueries.push({
          id: `query-in-uncertain-${item.candidate_text.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`,
          code: 'IV.H',
          reason: 'uncertain_diagnosis',
          prompt: `Chart documents "${item.candidate_text}" (${item.source_location}). Please confirm whether this condition is clinically confirmed or ruled out before assigning an ICD-11 MMS code.`,
          options: [],
        });
      }
      continue;
    }
    activeConditions.push(item);
  }

  for (const item of activeConditions.slice(0, 12)) {
    let matchedCode: string | null = null;
    let matchedTitle = item.candidate_text;
    let matchedScore = 0;
    let matchedChapter: string | null = null;
    let matchMethod = 'who_icd11_api_v2';

    try {
      const auto = await autocodeWhoIcd11Mms(item.candidate_text);
      if (auto.theCode) {
        matchedCode = auto.theCode;
        matchedTitle = auto.matchingText ?? item.candidate_text;
        matchedScore = auto.score !== null ? (auto.score > 1 ? Math.min(100, Math.round(auto.score)) : Math.round(auto.score * 100)) : 85;
        matchMethod = 'who_icd11_autocode_v2';
      }
    } catch {
      // Fall back to MMS search when autocode is unavailable or returns an error
    }

    if (!matchedCode) {
      const { results } = await searchWhoIcd11Mms(item.candidate_text, 4);
      if (results.length > 0) {
        const top = results[0];
        matchedCode = top.code;
        matchedTitle = top.title;
        matchedScore = Math.min(100, Math.round(top.score > 1 ? top.score * 10 : top.score * 100));
        matchedChapter = top.chapter;
      }
    }

    if (!matchedCode) {
      unmatchedConditions.push({
        text: item.candidate_text,
        sourceLocation: item.source_location,
        suggestions: [],
      });
      continue;
    }
    if (selected.has(matchedCode)) continue;

    selected.set(matchedCode, {
      sequence: selected.size + 1,
      oasisSlot: selected.size === 0 ? 'Primary Dx' : `Secondary #${selected.size}`,
      code: matchedCode,
      title: matchedTitle,
      billable: true,
      parentCode: matchedChapter,
      matchMethod,
      score: matchedScore,
      evidenceText: item.candidate_text,
      sourceLocation: item.source_location,
      sourceSnippet: item.source_snippet,
      origin: 'extracted',
      specificityFlag: /\bunspecified\b/i.test(matchedTitle),
      hasExcludes1: false,
      hasCodeFirst: false,
      hasUseAdditional: false,
    });
  }

  const rows = Array.from(selected.values());
  const patientId = `patient-${patientRef.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
  const fhirBundle: Record<string, unknown> = {
    resourceType: 'Bundle',
    type: 'collection',
    timestamp: new Date().toISOString(),
    meta: { tag: [{ system: 'urn:synthetic:notice', code: 'synthetic-testing-only' }] },
    entry: [
      {
        fullUrl: `urn:uuid:${patientId}`,
        resource: {
          resourceType: 'Patient',
          id: patientId,
          identifier: [{ system: 'urn:synthetic:india-homecare', value: patientRef }],
        },
      },
      ...rows.map((r) => ({
        fullUrl: `urn:uuid:condition-${r.sequence}-${r.code}`,
        resource: {
          resourceType: 'Condition',
          id: `condition-${r.sequence}-${r.code.replace(/[^a-zA-Z0-9]/g, '')}`,
          code: {
            coding: [
              {
                system: `http://id.who.int/icd/release/11/${status.releaseId}/mms`,
                version: status.releaseId,
                code: r.code,
                display: r.title,
              },
            ],
            text: r.title,
          },
          subject: { reference: `urn:uuid:${patientId}` },
          recordedDate: serviceDate,
          note: [{ text: `Source: ${r.sourceLocation} · Evidence: "${r.evidenceText}"` }],
        },
      })),
    ],
  };

  const auditorChecks: AuditorCheckItem[] = [
    {
      id: 'who-release',
      label: 'Pinned WHO ICD-11 MMS release',
      status: 'pass',
      detail: `Matched live against official WHO ICD-11 MMS release ${status.releaseId} (API v2).`,
    },
    {
      id: 'jurisdiction-isolation',
      label: 'US / India jurisdiction isolation',
      status: 'pass',
      detail: 'Zero US ICD-10-CM, OASIS-E2, or PDGM rules were applied to this India chart.',
    },
    {
      id: 'india-profile',
      label: 'India national / payer coding profile',
      status: 'review',
      detail: 'Human coder verification required — India payer-specific sequencing and billing edits are not yet validated locally.',
    },
    {
      id: 'safety-filter',
      label: 'Negation, history & uncertain filter',
      status: 'pass',
      detail:
        excludedForSafety.length > 0
          ? `Held back ${excludedForSafety.length} negated, historical, or uncertain mention(s).`
          : 'No negated, historical, or uncertain diagnosis terms triggered coding.',
    },
    {
      id: 'unmatched',
      label: 'Unmatched documentation review',
      status: unmatchedConditions.length > 0 ? 'review' : 'pass',
      detail:
        unmatchedConditions.length > 0
          ? `${unmatchedConditions.length} condition phrase(s) returned no WHO ICD-11 MMS match.`
          : 'All active extracted diagnoses matched WHO ICD-11 MMS candidates.',
    },
  ];

  return {
    jurisdiction: 'IN',
    serviceDate,
    codeSystem: 'ICD-11 MMS',
    release: `WHO ${status.releaseId}`,
    sourceType,
    pageCount,
    auditorStatus: rows.length > 0 ? 'PASS_WITH_REVIEW' : 'FAIL_REQUIRES_FIX',
    auditorSummary:
      rows.length > 0
        ? `Matched ${rows.length} live WHO ICD-11 MMS (${status.releaseId}) code candidate(s). Coder confirmation required because India national/payer policy edits remain unvalidated.`
        : 'No WHO ICD-11 MMS code candidates matched the active documented conditions.',
    auditorChecks,
    codes: rows,
    validationIssues: [],
    clinicianQueries,
    excludedForSafety,
    unmatchedConditions,
    extractedEvidence: evidence,
    appliedGuidelines: [`WHO ICD-11 MMS API v2 (${status.releaseId}) — live lookup`],
    emEstimate: null,
    pdgmAnalysis: null,
    fhirBundle,
    referenceSha256: null,
    tabularXmlSha256: null,
  };
}
