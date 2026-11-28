/** Thin client for the WhereIBeen account / admin API (same origin, session cookie). */
export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

export async function api(method, path, body) {
  let res;
  try {
    res = await fetch(path, {
      method,
      credentials: 'same-origin',
      cache: 'no-store',
      headers: {
        Accept: 'application/json',
        ...(method !== 'GET' ? { 'X-Requested-With': 'whereibeen', 'Content-Type': 'application/json' } : {}),
      },
      body: method !== 'GET' ? JSON.stringify(body || {}) : undefined,
    });
  } catch {
    throw new ApiError(0, 'offline', 'Cannot reach the WhereIBeen server. Check your connection.');
  }
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* non-JSON (e.g. dev server without API) */
  }
  if (!res.ok) throw new ApiError(res.status, data?.error || 'error', data?.message || `Request failed (${res.status}).`);
  return data || {};
}

export const apiGet = (path) => api('GET', path);
export const apiPost = (path, body) => api('POST', path, body);
export const apiPut = (path, body) => api('PUT', path, body);
export const apiPatch = (path, body) => api('PATCH', path, body);
export const apiDelete = (path) => api('DELETE', path);
