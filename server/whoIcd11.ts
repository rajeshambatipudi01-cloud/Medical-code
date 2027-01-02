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
