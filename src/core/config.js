const runtime = {
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
  googleRedirectUri: import.meta.env.VITE_GOOGLE_REDIRECT_URI || '',
};

const RUNTIME_KEYS = ['googleClientId', 'googleRedirectUri'];

/**
 * Docker images read GOOGLE_CLIENT_ID / GOOGLE_REDIRECT_URI at container start and serve them
 * as /config.json, so one image works for any domain. Local dev falls back to the VITE_* values.
 */
export async function loadConfig() {
  try {
    const res = await fetch(`${import.meta.env.BASE_URL}config.json`, { cache: 'no-store' });
    if (res.ok && (res.headers.get('content-type') || '').includes('json')) {
      const json = await res.json();
      for (const key of RUNTIME_KEYS) {
        if (typeof json[key] === 'string' && json[key].trim()) runtime[key] = json[key].trim();
      }
    }
  } catch {
    /* offline or no runtime config: keep build-time values */
  }
  return runtime;
}

export function getConfig() {
  return runtime;
}
