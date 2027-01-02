export const IS_STATIC_MODE = import.meta.env.VITE_STATIC_MODE === 'true';

type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

/**
 * Authenticated fetch wrapper that includes session cookies and the
 * CSRF custom header expected by cookie-authenticated API mutations.
 * In static GitHub Pages builds, routes requests directly to the
 * browser-local FY2027 engine.
 */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  if (IS_STATIC_MODE) {
    const { handleStaticApi } = await import('./staticApi.ts');
    return handleStaticApi(input, init);
  }

  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'HomecareWorkbench');
  }
  const resp = await fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });

  const urlStr = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
  if (resp.status === 401 && unauthorizedHandler && !urlStr.includes('/api/auth/login')) {
    unauthorizedHandler();
  }
  return resp;
}
