// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { getConfig } from '../src/core/config.js';
import { GMAIL_SCOPE, buildRedirectUrl, consumeRedirectResult, getRedirectUri, hasGmailAccess, usesRedirect } from '../src/auth/google.js';

const KEY = 'whereibeen.oauth-redirect';

function pending(extra = {}) {
  sessionStorage.setItem(KEY, JSON.stringify({ state: 'abc123', scope: 'openid email profile', intent: { type: 'signin' }, returnHash: '#/connect', ...extra }));
}

describe('Google redirect sign-in', () => {
  beforeEach(() => {
    Object.assign(getConfig(), { googleClientId: 'client.apps.googleusercontent.com', googleRedirectUri: '' });
    history.replaceState(null, '', '/');
  });
  afterEach(() => sessionStorage.clear());

  it('is off unless GOOGLE_REDIRECT_URI is set, and resolves relative callback paths', () => {
    expect(usesRedirect()).toBe(false);
    getConfig().googleRedirectUri = '/auth/callback';
    expect(usesRedirect()).toBe(true);
    expect(getRedirectUri()).toBe(`${location.origin}/auth/callback`);
    getConfig().googleRedirectUri = 'https://travel.example.com/auth/callback';
    expect(getRedirectUri()).toBe('https://travel.example.com/auth/callback');
  });

  it('builds the Google authorization URL with the configured callback', () => {
    getConfig().googleRedirectUri = 'https://travel.example.com/auth/callback';
    const url = new URL(buildRedirectUrl({ scope: GMAIL_SCOPE, hint: 'me@example.com', state: 's1' }));
    expect(url.origin + url.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      client_id: 'client.apps.googleusercontent.com',
      redirect_uri: 'https://travel.example.com/auth/callback',
      response_type: 'token',
      scope: GMAIL_SCOPE,
      include_granted_scopes: 'true',
      state: 's1',
      login_hint: 'me@example.com',
    });
  });

  it('ignores normal page loads', () => {
    history.replaceState(null, '', '/#/globe');
    expect(consumeRedirectResult()).toBeNull();
    expect(location.hash).toBe('#/globe');
  });

  it('accepts a matching callback, strips the token from the URL and restores the route', () => {
    pending({ scope: GMAIL_SCOPE, intent: { type: 'gmail', since: '2020-01-01', includePromotions: true } });
    history.replaceState(null, '', `/auth/callback#state=abc123&access_token=tok&expires_in=3599&scope=${encodeURIComponent(`email ${GMAIL_SCOPE}`)}`);
    const result = consumeRedirectResult();
    expect(result).toEqual({ intent: { type: 'gmail', since: '2020-01-01', includePromotions: true }, accessToken: 'tok' });
    expect(location.pathname).toBe('/');
    expect(location.hash).toBe('#/connect');
    expect(location.href).not.toContain('tok');
    expect(hasGmailAccess()).toBe(true);
    expect(sessionStorage.getItem(KEY)).toBeNull();
  });

  it('rejects a callback whose state does not match', () => {
    pending();
    history.replaceState(null, '', '/auth/callback#state=forged&access_token=evil');
    const result = consumeRedirectResult();
    expect(result.error.code).toBe('state_mismatch');
    expect(result.accessToken).toBeUndefined();
    expect(location.href).not.toContain('evil');
  });

  it('reports errors returned by Google and missing Gmail scope', () => {
    pending();
    history.replaceState(null, '', '/auth/callback#error=access_denied&state=abc123');
    expect(consumeRedirectResult().error.code).toBe('access_denied');

    pending({ scope: GMAIL_SCOPE, intent: { type: 'gmail' } });
    history.replaceState(null, '', '/auth/callback#state=abc123&access_token=tok&scope=email');
    expect(consumeRedirectResult()).toMatchObject({ intent: { type: 'gmail' }, error: { code: 'scope_denied' } });
  });
});
