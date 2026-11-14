import { getConfig } from '../core/config.js';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const PROFILE_SCOPES = 'openid email profile';
const GIS_SRC = 'https://accounts.google.com/gsi/client';
const GOOGLE_AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const REDIRECT_KEY = 'whereibeen.oauth-redirect';

let gisPromise = null;
let session = null; // { response, accessToken, expiresAt }

export class AuthError extends Error {
  constructor(code, message) {
    super(message || code);
    this.name = 'AuthError';
    this.code = code;
  }
}

const FRIENDLY = {
  popup_closed: 'The Google window was closed before finishing.',
  popup_failed_to_open: 'Your browser blocked the Google sign-in pop-up. Allow pop-ups for this site and try again.',
  access_denied: 'Permission was not granted.',
  scope_denied: 'Gmail access was not granted, so flights can’t be detected automatically.',
  not_configured: 'Google sign-in is not configured for this deployment yet (missing GOOGLE_CLIENT_ID).',
  redirect_uri_mismatch: 'Google rejected the callback URL. Add GOOGLE_REDIRECT_URI to the OAuth client’s Authorized redirect URIs.',
  state_mismatch: 'The Google sign-in response could not be verified. Please try again.',
};

export function friendlyAuthMessage(err) {
  return FRIENDLY[err?.code] || err?.message || 'Something went wrong talking to Google.';
}

export function isGoogleConfigured() {
  return !!getConfig().googleClientId;
}

/** Absolute callback URL when GOOGLE_REDIRECT_URI is set (relative paths resolve against this origin). */
export function getRedirectUri() {
  const uri = getConfig().googleRedirectUri;
  if (!uri) return '';
  try {
    return new URL(uri, location.origin).href;
  } catch {
    return '';
  }
}

export function usesRedirect() {
  return !!getRedirectUri();
}

function hasScope(response, scope) {
  return String(response?.scope || '')
    .split(/\s+/)
    .includes(scope);
}

function randomState() {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function setSession(response) {
  session = {
    response,
    accessToken: response.access_token,
    expiresAt: Date.now() + (Number(response.expires_in || 3600) - 90) * 1000,
  };
}

/** Builds the Google OAuth URL for the full-page redirect flow (used when GOOGLE_REDIRECT_URI is set). */
export function buildRedirectUrl({ scope, prompt = '', hint, state }) {
  const params = new URLSearchParams({
    client_id: getConfig().googleClientId,
    redirect_uri: getRedirectUri(),
    response_type: 'token',
    scope,
    include_granted_scopes: 'true',
    state,
  });
  if (prompt) params.set('prompt', prompt);
  if (hint) params.set('login_hint', hint);
  return `${GOOGLE_AUTH_URL}?${params}`;
}

function startRedirect({ scope, prompt, hint, intent }) {
  const state = randomState();
  const returnHash = /^#\/[\w-]*$/.test(location.hash) ? location.hash : '#/';
  sessionStorage.setItem(REDIRECT_KEY, JSON.stringify({ state, scope, intent, returnHash }));
  location.assign(buildRedirectUrl({ scope, prompt, hint, state }));
  // The page is navigating away to Google; the flow resumes in consumeRedirectResult().
  return new Promise(() => {});
}

/**
 * Finishes a redirect sign-in after Google sends the user back to GOOGLE_REDIRECT_URI.
 * Must run before routing: it strips the token from the URL and restores the app route.
 * Returns null when this page load is not an OAuth callback.
 */
export function consumeRedirectResult() {
  const fragment = location.hash.replace(/^#/, '');
  if (!/(^|&)(access_token|error)=/.test(fragment)) return null;

  let pending = null;
  try {
    pending = JSON.parse(sessionStorage.getItem(REDIRECT_KEY) || 'null');
  } catch {
    /* corrupted entry: treated as unverifiable */
  }
  sessionStorage.removeItem(REDIRECT_KEY);
  history.replaceState(null, '', `${import.meta.env.BASE_URL}${pending?.returnHash || '#/'}`);

  const params = new URLSearchParams(fragment);
  const intent = pending?.intent || { type: 'signin' };
  if (!pending || params.get('state') !== pending.state) return { intent, error: new AuthError('state_mismatch') };
  if (params.get('error')) return { intent, error: new AuthError(params.get('error'), params.get('error_description') || undefined) };

  const response = Object.fromEntries(params);
  if (pending.scope === GMAIL_SCOPE && !hasScope(response, GMAIL_SCOPE)) return { intent, error: new AuthError('scope_denied') };
  setSession(response);
  return { intent, accessToken: response.access_token };
}

/** Loads Google Identity Services early so pop-ups open directly from the click. */
export function loadGis() {
  if (!isGoogleConfigured()) return Promise.reject(new AuthError('not_configured'));
  gisPromise ??= new Promise((resolve, reject) => {
    if (window.google?.accounts?.oauth2) return resolve(window.google);
    const script = document.createElement('script');
    script.src = GIS_SRC;
    script.async = true;
    script.defer = true;
    script.onload = () => resolve(window.google);
    script.onerror = () => {
      gisPromise = null;
      reject(new AuthError('gis_failed', 'Could not reach Google. Check your connection and try again.'));
    };
    document.head.appendChild(script);
  });
  return gisPromise;
}

function requestToken({ scope, prompt = '', hint, intent = { type: 'signin' } }) {
  if (!isGoogleConfigured()) return Promise.reject(new AuthError('not_configured'));
  if (usesRedirect()) return startRedirect({ scope, prompt, hint, intent });
  const oauth2 = window.google?.accounts?.oauth2;
  if (!oauth2) {
    // Fallback when the script is not ready yet; the pop-up may then need a second click.
    return loadGis().then(() => requestToken({ scope, prompt, hint, intent }));
  }
  return new Promise((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: getConfig().googleClientId,
      scope,
      include_granted_scopes: true,
      prompt,
      login_hint: hint || undefined,
      callback: (response) => {
        if (response.error) {
          reject(new AuthError(response.error, response.error_description));
          return;
        }
        setSession(response);
        resolve(response);
      },
      error_callback: (err) => reject(new AuthError(err?.type || 'unknown', err?.message)),
    });
    client.requestAccessToken();
  });
}

export async function fetchUserInfo(accessToken) {
  const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', { headers: { Authorization: `Bearer ${accessToken}` } });
  if (!res.ok) throw new AuthError('userinfo_failed', 'Could not read your Google profile.');
  const u = await res.json();
  return {
    sub: u.sub,
    name: u.name || u.email,
    givenName: u.given_name || (u.name || '').split(' ')[0],
    email: u.email,
    picture: u.picture || '',
    mode: 'google',
  };
}

/** Step 1 — sign in with basic profile scopes only. */
export async function signIn() {
  const response = await requestToken({ scope: PROFILE_SCOPES, prompt: 'select_account' });
  return fetchUserInfo(response.access_token);
}

export function hasGmailAccess() {
  return !!session && session.expiresAt > Date.now() && hasScope(session.response, GMAIL_SCOPE);
}

/**
 * Step 2 — incremental consent for read-only Gmail. Must be called from a click.
 * `resume` is kept across the redirect flow so the scan can continue after Google returns.
 */
export async function requestGmailAccess(hint, { force = false, resume = {} } = {}) {
  if (!force && hasGmailAccess()) return session.accessToken;
  const response = await requestToken({ scope: GMAIL_SCOPE, hint, intent: { ...resume, type: 'gmail' } });
  if (!hasScope(response, GMAIL_SCOPE)) throw new AuthError('scope_denied');
  return response.access_token;
}

export function signOut() {
  const token = session?.accessToken;
  session = null;
  if (token && window.google?.accounts?.oauth2) {
    try {
      window.google.accounts.oauth2.revoke(token, () => {});
    } catch {
      /* best effort */
    }
  }
}
