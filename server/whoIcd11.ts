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
}

let cachedToken: CachedToken | null = null;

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
  return Boolean(process.env.WHO_ICD_CLIENT_ID?.trim() && process.env.WHO_ICD_CLIENT_SECRET?.trim());
}

function getReleaseId(): string {
  const raw = process.env.WHO_ICD_RELEASE?.trim();
  return raw && /^\d{4}-\d{2}$/.test(raw) ? raw : DEFAULT_RELEASE_ID;
}

export function getWhoClientConfig(): WhoClientConfig {
  const oauthConfigured = isWhoOauthConfigured();
  const releaseId = getReleaseId();
  const customRaw = process.env.WHO_ICD_BASE_URL?.trim() ?? '';
  const validatedCustom = customRaw ? validateWhoBaseUrl(customRaw) : null;

  if (customRaw && !validatedCustom) {
    return {
      apiServerUrl: oauthConfigured ? DEFAULT_PROD_BASE : DEFAULT_DEV_TEST_BASE,
      apiSecured: oauthConfigured,
      mode: oauthConfigured ? 'production_oauth' : 'developer_test',
      releaseId,
      linearization: DEFAULT_LINEARIZATION,
      oauthConfigured,
      warning: 'WHO_ICD_BASE_URL was ignored because it was not a valid http/https URL.',
    };
  }

  if (validatedCustom) {
    const isOfficialWhoCloud = /^https:\/\/id\.who\.int\b/i.test(validatedCustom);
    return {
      apiServerUrl: validatedCustom,
      apiSecured: isOfficialWhoCloud && oauthConfigured,
      mode: isOfficialWhoCloud && oauthConfigured ? 'production_oauth' : 'custom_container',
      releaseId,
      linearization: DEFAULT_LINEARIZATION,
      oauthConfigured,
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
  };
}

/**
 * Fetches and caches an OAuth 2.0 client_credentials token from WHO
 * strictly on the server so client_id / client_secret never reach the browser.
 */
export async function fetchWhoAccessToken(): Promise<string> {
  const clientId = process.env.WHO_ICD_CLIENT_ID?.trim();
  const clientSecret = process.env.WHO_ICD_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error('WHO ICD-11 OAuth credentials are not configured in Settings → Secrets.');
  }

  const now = Date.now();
  if (cachedToken && cachedToken.expiresAtMs - 60_000 > now) {
    return cachedToken.accessToken;
  }

  const basicAuth = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
  const resp = await fetch(WHO_TOKEN_URL, {
    method: 'POST',
    headers: {
      Authorization: `Basic ${basicAuth}`,
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: 'grant_type=client_credentials&scope=icdapi_access',
  });

  if (!resp.ok) {
    throw new Error(`WHO token endpoint responded with HTTP ${resp.status}.`);
  }

  const data = (await resp.json()) as { access_token?: string; expires_in?: number };
  if (!data.access_token) {
    throw new Error('WHO token response did not include an access_token.');
  }

  const ttlSec = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
  cachedToken = {
    accessToken: data.access_token,
    expiresAtMs: now + ttlSec * 1000,
  };
  return data.access_token;
}
