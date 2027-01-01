// Holds the Bearer session token strictly in JavaScript memory (never localStorage or sessionStorage).
let memoryToken: string | null = null;
let onUnauthorizedHandler: (() => void) | null = null;

export function setAuthToken(token: string | null): void {
  memoryToken = token;
}

export function getAuthToken(): string | null {
  return memoryToken;
}

export function setOnUnauthorized(handler: (() => void) | null): void {
  onUnauthorizedHandler = handler;
}

const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';

export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  if (IS_STATIC_MODE) {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (urlStr.startsWith('/api/') || urlStr.includes('/api/')) {
      const { handleStaticApi } = await import('./staticApi');
      return handleStaticApi(input, init);
    }
  }
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'fetch');
  }
  if (memoryToken && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${memoryToken}`);
  }
  const res = await fetch(input, {
    ...init,
    credentials: init.credentials ?? 'same-origin',
    headers,
  });
  if (res.status === 401 && onUnauthorizedHandler) {
    const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    if (!urlStr.includes('/api/auth/')) {
      memoryToken = null;
      onUnauthorizedHandler();
    }
  }
  return res;
}
