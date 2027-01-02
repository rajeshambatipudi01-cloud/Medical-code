const DEFAULT_PROD_BASE = 'https://id.who.int';
const DEFAULT_DEV_TEST_BASE = 'https://icd11restapi-developer-test.azurewebsites.net';
const WHO_TOKEN_URL = 'https://icdaccessmanagement.who.int/connect/token';
const DEFAULT_RELEASE_ID = '2026-01';
const DEFAULT_LINEARIZATION = 'mms';

export interface WhoClientConfig {
  apiServerUrl: string;
  apiSecured: boolean;
  mode: 'production_oauth' | 'custom_container' | 'developer_test';
  releaseId: string;
  linearization: string;
  oauthConfigured: boolean;
  warning?: string;
}

interface CachedToken {
  accessToken: string;
  expiresAtMs: number;
  credFingerprint: string;
}

let cachedToken: CachedToken | null = null;

function readCleanEnv(name: string): string {
  const raw = (process.env[name] ?? '').trim();
  if (raw.length >= 2 && ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'")))) {
    return raw.slice(1, -1).trim();
  }
  return raw;
}

function isPrivateMetadataHost(hostname: string): boolean {
  const h = hostname.toLowerCase();
  return h === '169.254.169.254' || h === 'metadata.google.internal' || h === 'metadata';
}

export function validateWhoBaseUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (isPrivateMetadataHost(parsed.hostname)) return null;
    return `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

export function isWhoOauthConfigured(): boolean {
  return Boolean(readCleanEnv('WHO_ICD_CLIENT_ID') && readCleanEnv('WHO_ICD_CLIENT_SECRET'));
}

function getReleaseId(): string {
  const raw = readCleanEnv('WHO_ICD_RELEASE');
  return raw && /^\d{4}-\d{2}$/.test(raw) ? raw : DEFAULT_RELEASE_ID;
}

function getCredentialWarning(): string | undefined {
  const hasId = Boolean(readCleanEnv('WHO_ICD_CLIENT_ID'));
  const hasSecret = Boolean(readCleanEnv('WHO_ICD_CLIENT_SECRET'));
  if (hasId && !hasSecret) {
    return 'WHO_ICD_CLIENT_ID is set, but WHO_ICD_CLIENT_SECRET is missing. Add both in Settings → Secrets to enable production OAuth.';
  }
  if (!hasId && hasSecret) {
    return 'WHO_ICD_CLIENT_SECRET is set, but WHO_ICD_CLIENT_ID is missing. Add both in Settings → Secrets to enable production OAuth.';
  }
  return undefined;
}

export function getWhoClientConfig(): WhoClientConfig {
  const oauthConfigured = isWhoOauthConfigured();
  const releaseId = getReleaseId();
  const partialWarning = getCredentialWarning();
  const customRaw = readCleanEnv('WHO_ICD_BASE_URL');
  const validatedCustom = customRaw ? validateWhoBaseUrl(customRaw) : null;

  if (customRaw && !validatedCustom) {
    return {
      apiServerUrl: oauthConfigured ? DEFAULT_PROD_BASE : DEFAULT_DEV_TEST_BASE,
      apiSecured: oauthConfigured,
      mode: oauthConfigured ? 'production_oauth' : 'developer_test',
      releaseId,
      linearization: DEFAULT_LINEARIZATION,
      oauthConfigured,
      warning: partialWarning ?? 'WHO_ICD_BASE_URL was ignored because it was not a valid http/https URL.',
    };
  }

  if (validatedCustom) {
    const isOfficialWhoCloud = /^https:\/\/id\.who\.int\b/i.test(validatedCustom);
    if (isOfficialWhoCloud && !oauthConfigured) {
      return {
        apiServerUrl: DEFAULT_DEV_TEST_BASE,
        apiSecured: false,
        mode: 'developer_test',
        releaseId,
        linearization: DEFAULT_LINEARIZATION,
        oauthConfigured: false,
        warning:
          partialWarning ??
          'id.who.int requires both WHO_ICD_CLIENT_ID and WHO_ICD_CLIENT_SECRET. Falling back to the public developer test server.',
      };
    }
    return {
      apiServerUrl: validatedCustom,
      apiSecured: isOfficialWhoCloud && oauthConfigured,
      mode: isOfficialWhoCloud && oauthConfigured ? 'production_oauth' : 'custom_container',
      releaseId,
      linearization: DEFAULT_LINEARIZATION,
      oauthConfigured,
      warning: partialWarning,
    };
  }

  if (oauthConfigured) {
    return {
      apiServerUrl: DEFAULT_PROD_BASE,
      apiSecured: true,
      mode: 'production_oauth',
      releaseId,
      linearization: DEFAULT_LINEARIZATION,
      oauthConfigured: true,
    };
  }

  return {
    apiServerUrl: DEFAULT_DEV_TEST_BASE,
    apiSecured: false,
    mode: 'developer_test',
    releaseId,
    linearization: DEFAULT_LINEARIZATION,
    oauthConfigured: false,
    warning: partialWarning,
  };
}

/**
 * Fetches and caches an OAuth 2.0 client_credentials token from WHO
 * strictly on the server so client_id / client_secret never reach the browser.
 */
export async function fetchWhoAccessToken(): Promise<string> {
  const clientId = readCleanEnv('WHO_ICD_CLIENT_ID');
  const clientSecret = readCleanEnv('WHO_ICD_CLIENT_SECRET');
  if (!clientId || !clientSecret) {
    throw new Error('WHO ICD-11 OAuth credentials (WHO_ICD_CLIENT_ID and WHO_ICD_CLIENT_SECRET) are not configured in Settings → Secrets.');
  }

  const credFingerprint = `${clientId.length}:${clientId.slice(0, 6)}:${clientSecret.length}`;
  const now = Date.now();
  if (cachedToken && cachedToken.credFingerprint === credFingerprint && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.accessToken;
  }

  const body = new URLSearchParams({
    grant_type: 'client_credentials',
    scope: 'icdapi_access',
  });
  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  let resp: Response;
  try {
    resp = await fetch(WHO_TOKEN_URL, {
      method: 'POST',
      headers: {
        Authorization: `Basic ${basicAuth}`,
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: body.toString(),
      signal: controller.signal,
    });
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    let detail = `WHO token endpoint responded with HTTP ${resp.status}.`;
    try {
      const errBody = (await resp.json()) as { error?: string; error_description?: string };
      if (errBody.error === 'invalid_client') {
        detail = 'WHO rejected WHO_ICD_CLIENT_ID / WHO_ICD_CLIENT_SECRET (invalid_client). Verify both keys from icd.who.int/icdapi/Account/Login.';
      } else if (errBody.error_description || errBody.error) {
        detail = `WHO OAuth error: ${errBody.error_description || errBody.error}`;
      }
    } catch {
      // keep default HTTP status message
    }
    throw new Error(detail);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('WHO token response did not include an access_token.');
  }

  const ttlSec = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: now + ttlSec * 1000,
    credFingerprint,
  };
  return data.access_token;
}

/**
 * Validates and maps a WHO ICD entity URI onto the configured WHO API origin
 * to prevent SSRF while supporting both production id.who.int and the public
 * developer test server.
 */
export function resolveWhoEntityUrl(rawUri: string, config: WhoClientConfig = getWhoClientConfig()): string | null {
  const trimmed = rawUri.trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
  if (isPrivateMetadataHost(parsed.hostname)) return null;
  if (!/^\/icd\/(release\/11\/|entity\/)/i.test(parsed.pathname)) return null;

  let targetOrigin: string;
  try {
    targetOrigin = new URL(config.apiServerUrl).origin;
  } catch {
    return null;
  }

  const isOfficialHost = /^id\.who\.int$/i.test(parsed.hostname);
  const isDevTestHost = /^icd11restapi-developer-test\.azurewebsites\.net$/i.test(parsed.hostname);
  const matchesConfiguredOrigin = parsed.origin === targetOrigin;

  if (!isOfficialHost && !isDevTestHost && !matchesConfiguredOrigin) return null;

  return `${targetOrigin}${parsed.pathname}${parsed.search}`;
}

export async function fetchWhoEntityDetails(rawUri: string, language = 'en') {
  const { isCodeBearingWhoEntity, parseWhoIcdConcept } = await import('./whoIcdSchema.ts');
  const config = getWhoClientConfig();
  const targetUrl = resolveWhoEntityUrl(rawUri, config);
  if (!targetUrl) {
    throw new Error('Invalid or disallowed WHO ICD-11 entity URI.');
  }

  const safeLang = /^[a-z]{2}(?:-[A-Z]{2})?$/.test(language) ? language : 'en';
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'Accept-Language': safeLang,
    'API-Version': 'v2',
  };
  if (config.apiSecured) {
    const token = await fetchWhoAccessToken();
    headers.Authorization = `Bearer ${token}`;
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 8000);
  let resp: Response;
  try {
    resp = await fetch(targetUrl, { headers, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }

  if (!resp.ok) {
    throw new Error(`WHO ICD-11 API returned HTTP ${resp.status} while loading entity details.`);
  }

  const payload = await resp.json();
  const concept = parseWhoIcdConcept(payload);
  return {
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
  };
}
