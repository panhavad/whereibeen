const runtime = {
  googleClientId: import.meta.env.VITE_GOOGLE_CLIENT_ID || '',
  googleRedirectUri: import.meta.env.VITE_GOOGLE_REDIRECT_URI || '',
  googleSso: false,
  setupRequired: false,
  registrationOpen: true,
};

const STRING_KEYS = ['googleClientId', 'googleRedirectUri'];
const BOOL_KEYS = ['googleSso', 'setupRequired', 'registrationOpen'];

/**
 * The server publishes the Google client ID (configured by an administrator in Settings, or
 * GOOGLE_CLIENT_ID) at /api/config. The VITE_* values are only a fallback for a static build.
 */
export async function loadConfig() {
  for (const path of ['api/config', 'config.json']) {
    try {
      const res = await fetch(`${import.meta.env.BASE_URL}${path}`, { cache: 'no-store' });
      if (!res.ok || !(res.headers.get('content-type') || '').includes('json')) continue;
      const json = await res.json();
      for (const key of STRING_KEYS) {
        if (typeof json[key] === 'string' && json[key].trim()) runtime[key] = json[key].trim();
      }
      for (const key of BOOL_KEYS) if (typeof json[key] === 'boolean') runtime[key] = json[key];
      break;
    } catch {
      /* offline or no runtime config: keep build-time values */
    }
  }
  return runtime;
}

export function getConfig() {
  return runtime;
}
