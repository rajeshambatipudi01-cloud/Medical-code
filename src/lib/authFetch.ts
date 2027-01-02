type UnauthorizedHandler = () => void;

let unauthorizedHandler: UnauthorizedHandler | null = null;

export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  unauthorizedHandler = handler;
}

/**
 * Authenticated fetch wrapper that includes session cookies and the
 * CSRF custom header expected by cookie-authenticated API mutations.
 */
export async function authFetch(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  if (!headers.has('X-Requested-With')) {
    headers.set('X-Requested-With', 'HomecareWorkbench');
  }
  const resp = await fetch(input, {
    ...init,
    credentials: 'include',
    headers,
  });

  if (resp.status === 401 && unauthorizedHandler) {
    unauthorizedHandler();
  }
  return resp;
}
