import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../server/app.js';
import { applySecurityHeaders, createStaticHandler } from '../server/static.js';
import { base32Encode, totpCode, totpStep, verifyTotp } from '../server/crypto.js';

const DAY = 86400000;
let clock = Date.UTC(2026, 0, 1);
let server;
let base;
let app;
let googleProfile = { sub: 'g-1', email: 'sso@example.com', email_verified: true, name: 'Sso User' };

const fakeGoogle = async (url) => {
  if (String(url).includes('/token')) return new Response(JSON.stringify({ access_token: 'at' }), { status: 200 });
  return new Response(JSON.stringify(googleProfile), { status: 200 });
};

function startServer() {
  const dist = mkdtempSync(join(tmpdir(), 'wib-dist-'));
  mkdirSync(join(dist, 'assets'));
  writeFileSync(join(dist, 'index.html'), '<!doctype html><title>app</title>');
  writeFileSync(join(dist, 'assets', 'app-abc123.js'), 'console.log(1)');
  app = createApp({ dbPath: ':memory:', env: { APP_SECRET: 'test-secret' }, now: () => clock, fetchImpl: fakeGoogle });
  const serveStatic = createStaticHandler(dist);
  server = createServer(async (req, res) => {
    applySecurityHeaders(res);
    if (!(await app.handle(req, res))) serveStatic(req, res);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`)));
}

/** Minimal browser-like client with a cookie jar. */
function client() {
  const jar = new Map();
  const call = async (method, path, body, headers = {}) => {
    const res = await fetch(base + path, {
      method,
      redirect: 'manual',
      headers: {
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...(method !== 'GET' ? { 'X-Requested-With': 'whereibeen' } : {}),
        cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; '),
        ...headers,
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    for (const c of res.headers.getSetCookie()) {
      const [pair] = c.split(';');
      const [k, v] = pair.split('=');
      if (/Max-Age=0/.test(c)) jar.delete(k);
      else jar.set(k, v);
    }
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch {
      /* not json */
    }
    return { status: res.status, json, headers: res.headers, text };
  };
  return {
    jar,
    get: (p, h) => call('GET', p, undefined, h),
    post: (p, b = {}, h) => call('POST', p, b, h),
    patch: (p, b = {}) => call('PATCH', p, b),
    put: (p, b = {}) => call('PUT', p, b),
    del: (p) => call('DELETE', p),
  };
}

const code = (secret, offset = 0) => totpCode(secret, totpStep(clock) + offset);

beforeAll(async () => {
  base = await startServer();
});
afterAll(() => {
  server.close();
  app.close();
});

describe('TOTP', () => {
  it('matches the RFC 6238 test vector', () => {
    const secret = base32Encode(Buffer.from('12345678901234567890'));
    expect(totpCode(secret, 1)).toBe('287082');
    expect(verifyTotp(secret, '287082', { now: 59000 })).toBe(1);
    expect(verifyTotp(secret, '287082', { now: 59000, lastStep: 1 })).toBeNull();
  });
});

describe('accounts, approval and roles', () => {
  const admin = client();
  const alice = client();

  it('makes the very first user the administrator', async () => {
    expect((await admin.get('/api/config')).json.setupRequired).toBe(true);
    const r = await admin.post('/api/auth/register', { email: 'Admin@Example.com', name: 'Ada', password: 'correct horse' });
    expect(r.status).toBe(200);
    expect(r.json.user).toMatchObject({ email: 'admin@example.com', role: 'admin', approved: true, locked: false });
    expect(r.headers.get('set-cookie')).toMatch(/wib_session=.*HttpOnly.*|HttpOnly.*wib_session/);
    expect((await admin.get('/api/config')).json.setupRequired).toBe(false);
  });

  it('registers later users as normal users that need approval', async () => {
    const r = await alice.post('/api/auth/register', { email: 'alice@example.com', name: 'Alice', password: 'alice-password' });
    expect(r.json.user).toMatchObject({ role: 'user', approved: false, locked: true, lockReason: 'pending' });
    expect((await alice.get('/api/admin/users')).status).toBe(403);
    expect((await alice.post('/api/auth/register', { email: 'alice@example.com', password: 'whatever123' })).status).toBe(409);
  });

  it('lets the administrator approve, and blocks self-destructive admin actions', async () => {
    const users = (await admin.get('/api/admin/users')).json.users;
    const aliceRow = users.find((u) => u.email === 'alice@example.com');
    const adminRow = users.find((u) => u.role === 'admin');
    expect((await admin.patch(`/api/admin/users/${aliceRow.id}`, { approved: true })).json.user.locked).toBe(false);
    expect((await alice.get('/api/me')).json.user.locked).toBe(false);
    expect((await admin.del(`/api/admin/users/${adminRow.id}`)).status).toBe(400);
    expect((await admin.patch(`/api/admin/users/${adminRow.id}`, { expiresAt: clock + DAY })).status).toBe(400);
    expect((await admin.patch(`/api/admin/users/${adminRow.id}`, { role: 'user' })).status).toBe(400);
  });

  it('adds users with a temporary password that must be changed', async () => {
    const r = await admin.post('/api/admin/users', { email: 'bob@example.com', name: 'Bob' });
    expect(r.json.temporaryPassword).toMatch(/^[A-Za-z0-9]{14}$/);
    expect(r.json.user).toMatchObject({ approved: true, mustChangePassword: true });
    const bob = client();
    await bob.post('/api/auth/login', { email: 'bob@example.com', password: r.json.temporaryPassword });
    expect((await bob.get('/api/me')).json.user.mustChangePassword).toBe(true);
    expect((await bob.post('/api/account/2fa/setup')).status).toBe(403);
    expect((await bob.post('/api/account/password', { newPassword: 'bob-new-password' })).json.user.mustChangePassword).toBe(false);
  });

  it('resets passwords for other users and signs them out everywhere', async () => {
    const aliceId = (await alice.get('/api/me')).json.user.id;
    const r = await admin.post(`/api/admin/users/${aliceId}/reset-password`, {});
    expect(r.json.temporaryPassword).toBeTruthy();
    expect((await alice.get('/api/me')).status).toBe(401);
    expect((await alice.post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password' })).status).toBe(401);
    expect((await alice.post('/api/auth/login', { email: 'alice@example.com', password: r.json.temporaryPassword })).status).toBe(200);
    await alice.post('/api/account/password', { newPassword: 'alice-password-2' });
  });

  it('removes users', async () => {
    const bobId = (await admin.get('/api/admin/users')).json.users.find((u) => u.email === 'bob@example.com').id;
    expect((await admin.del(`/api/admin/users/${bobId}`)).status).toBe(200);
    expect((await client().post('/api/auth/login', { email: 'bob@example.com', password: 'bob-new-password' })).status).toBe(401);
  });

  describe('expiration and license keys', () => {
    let aliceId;
    beforeEach(async () => {
      aliceId = (await admin.get('/api/admin/users')).json.users.find((u) => u.email === 'alice@example.com').id;
    });

    it('locks an expired normal user but still lets them sign in', async () => {
      await admin.patch(`/api/admin/users/${aliceId}`, { expiresAt: clock + DAY });
      clock += 2 * DAY;
      const me = await alice.get('/api/me');
      expect(me.status).toBe(200);
      expect(me.json.user).toMatchObject({ locked: true, lockReason: 'expired' });
    });

    it('reactivates with a single-use license key of a custom duration', async () => {
      const gen = await admin.post('/api/admin/licenses', { days: 45, count: 2, note: 'Q1' });
      expect(gen.json.keys).toHaveLength(2);
      expect(gen.json.keys[0]).toMatch(/^WIB(-[A-Z0-9]{5}){4}$/);
      const listed = (await admin.get('/api/admin/licenses')).json.licenses;
      expect(JSON.stringify(listed)).not.toContain(gen.json.keys[0]);
      expect((await alice.post('/api/account/license', { key: 'WIB-AAAAA-BBBBB-CCCCC-DDDDD' })).status).toBe(400);
      const r = await alice.post('/api/account/license', { key: gen.json.keys[0].toLowerCase() });
      expect(r.json.user.locked).toBe(false);
      expect(r.json.user.expiresAt).toBe(clock + 45 * DAY);
      expect((await alice.post('/api/account/license', { key: gen.json.keys[0] })).json.error).toBe('license_used');
      const revoke = (await admin.get('/api/admin/licenses')).json.licenses.find((l) => l.status === 'available');
      await admin.del(`/api/admin/licenses/${revoke.id}`);
      expect((await alice.post('/api/account/license', { key: gen.json.keys[1] })).json.error).toBe('invalid_license');
    });

    it('lets the administrator renew directly without a key', async () => {
      clock += 60 * DAY;
      // Both idle sessions ended after 30 days; expired users can still sign in.
      expect((await alice.get('/api/me')).status).toBe(401);
      await admin.post('/api/auth/login', { email: 'admin@example.com', password: 'correct horse' });
      expect((await alice.post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password-2' })).status).toBe(200);
      expect((await alice.get('/api/me')).json.user.lockReason).toBe('expired');
      const r = await admin.post(`/api/admin/users/${aliceId}/renew`, { days: 30 });
      expect(r.json.user).toMatchObject({ locked: false, expiresAt: clock + 30 * DAY });
      expect((await admin.post(`/api/admin/users/${aliceId}/renew`, { expiresAt: null })).json.user.expiresAt).toBeNull();
      // An unlimited account cannot spend (and be shortened by) a license key.
      const spare = (await admin.post('/api/admin/licenses', { days: 7 })).json.keys[0];
      expect((await alice.post('/api/account/license', { key: spare })).json.error).toBe('not_needed');
      expect((await alice.get('/api/me')).json.user.expiresAt).toBeNull();
    });

    it('does not let a pending account use a license key', async () => {
      const pending = client();
      await pending.post('/api/auth/register', { email: 'pending@example.com', password: 'pending-pass-1' });
      const key = (await admin.post('/api/admin/licenses', { days: 7 })).json.keys[0];
      expect((await pending.post('/api/account/license', { key })).json.error).toBe('not_approved');
      expect((await admin.get('/api/admin/licenses')).json.licenses.find((l) => l.hint === key.slice(-5)).status).toBe('available');
    });
  });

  describe('two-factor authentication', () => {
    it('enables 2FA with an authenticator code and requires it at sign-in', async () => {
      const setup = await alice.post('/api/account/2fa/setup');
      expect(setup.json.otpauthUrl).toMatch(/^otpauth:\/\/totp\/WhereIBeen/);
      expect((await alice.post('/api/account/2fa/enable', { code: '000000' })).status).toBe(400);
      const enabled = await alice.post('/api/account/2fa/enable', { code: code(setup.json.secret) });
      expect(enabled.json.recoveryCodes).toHaveLength(8);
      clock += 60000;

      const fresh = client();
      const step1 = await fresh.post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password-2' });
      expect(step1.json).toMatchObject({ mfaRequired: true });
      expect(fresh.jar.has('wib_session')).toBe(false);
      expect((await fresh.post('/api/auth/2fa', { mfaToken: step1.json.mfaToken, code: '123456' })).status).toBe(401);
      const ok = await fresh.post('/api/auth/2fa', { mfaToken: step1.json.mfaToken, code: code(setup.json.secret) });
      expect(ok.status).toBe(200);
      expect(fresh.jar.has('wib_session')).toBe(true);

      // Same code cannot be replayed; a recovery code works exactly once.
      const again = await client().post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password-2' });
      expect((await client().post('/api/auth/2fa', { mfaToken: again.json.mfaToken, code: code(setup.json.secret) })).status).toBe(401);
      const rc = enabled.json.recoveryCodes[0];
      const c1 = client();
      const s1 = await c1.post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password-2' });
      expect((await c1.post('/api/auth/2fa', { mfaToken: s1.json.mfaToken, code: rc })).status).toBe(200);
      const s2 = await client().post('/api/auth/login', { email: 'alice@example.com', password: 'alice-password-2' });
      expect((await client().post('/api/auth/2fa', { mfaToken: s2.json.mfaToken, code: rc })).status).toBe(401);
    });

    it('lets the administrator reset a user’s 2FA', async () => {
      const aliceId = (await alice.get('/api/me')).json.user.id;
      expect((await admin.post(`/api/admin/users/${aliceId}/reset-2fa`)).json.user.totpEnabled).toBe(false);
    });
  });

  describe('Google SSO settings and sign-in', () => {
    it('keeps the client secret write-only', async () => {
      const r = await admin.put('/api/admin/settings', { googleClientId: '123-abc.apps.googleusercontent.com', googleClientSecret: 'GOCSPX-super-secret' });
      expect(r.json).toMatchObject({ googleClientSecretSet: true, ssoEnabled: true });
      expect(JSON.stringify(r.json)).not.toContain('super-secret');
      expect(JSON.stringify((await admin.get('/api/admin/settings')).json)).not.toContain('super-secret');
      expect(app.db.prepare("SELECT value FROM settings WHERE key = 'google_client_secret'").get().value).not.toContain('super-secret');
      expect((await alice.put('/api/admin/settings', { googleClientId: '' })).status).toBe(403);
      const cfg = (await client().get('/api/config')).json;
      expect(cfg).toMatchObject({ googleSso: true, googleClientId: '123-abc.apps.googleusercontent.com' });
      expect(JSON.stringify(cfg)).not.toContain('secret');
    });

    it('signs in through the code flow and creates a pending user', async () => {
      const browser = client();
      const start = await browser.get('/api/auth/google/start');
      expect(start.status).toBe(302);
      const location = new URL(start.headers.get('location'));
      expect(location.origin).toBe('https://accounts.google.com');
      expect(location.searchParams.get('response_type')).toBe('code');
      const state = location.searchParams.get('state');

      // A callback carrying someone else's state (no matching browser cookie) is rejected.
      const victimState = new URL((await client().get('/api/auth/google/start')).headers.get('location')).searchParams.get('state');
      const forged = await browser.get(`/api/auth/google/callback?code=x&state=${victimState}`);
      expect(forged.headers.get('location')).toBe('/#/login?error=state_mismatch');
      const restart = await browser.get('/api/auth/google/start');
      const freshState = new URL(restart.headers.get('location')).searchParams.get('state');
      expect(freshState).not.toBe(state);

      const cb = await browser.get(`/api/auth/google/callback?code=abc&state=${freshState}`);
      expect(cb.headers.get('location')).toBe('/#/');
      expect((await browser.get('/api/me')).json.user).toMatchObject({ email: 'sso@example.com', google: true, lockReason: 'pending' });
    });

    it('rejects unverified Google emails', async () => {
      googleProfile = { sub: 'g-2', email: 'x@example.com', email_verified: false };
      const browser = client();
      const state = new URL((await browser.get('/api/auth/google/start')).headers.get('location')).searchParams.get('state');
      expect((await browser.get(`/api/auth/google/callback?code=abc&state=${state}`)).headers.get('location')).toBe('/#/login?error=email_not_verified');
    });

    it('resets credentials when Google proves ownership of a self-registered email (pre-hijacking)', async () => {
      const attacker = client();
      await attacker.post('/api/auth/register', { email: 'victim@example.com', password: 'attacker-pass' });
      googleProfile = { sub: 'g-victim', email: 'victim@example.com', email_verified: true, name: 'Victim' };
      const owner = client();
      const state = new URL((await owner.get('/api/auth/google/start')).headers.get('location')).searchParams.get('state');
      expect((await owner.get(`/api/auth/google/callback?code=abc&state=${state}`)).headers.get('location')).toBe('/#/');
      expect((await owner.get('/api/me')).json.user).toMatchObject({ email: 'victim@example.com', google: true, hasPassword: false, totpEnabled: false });
      expect((await attacker.get('/api/me')).status).toBe(401);
      expect((await client().post('/api/auth/login', { email: 'victim@example.com', password: 'attacker-pass' })).status).toBe(401);
    });
  });
});

describe('security of the HTTP layer', () => {
  it('blocks cross-site and header-less mutations', async () => {
    const noHeader = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    expect(noHeader.status).toBe(403);
    const foreign = await fetch(`${base}/api/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'whereibeen', Origin: 'https://evil.example' }, body: '{}' });
    expect(foreign.status).toBe(403);
  });

  it('rate-limits password guessing', async () => {
    const c = client();
    const statuses = [];
    for (let i = 0; i < 12; i++) statuses.push((await c.post('/api/auth/login', { email: 'nobody@example.com', password: `guess-${i}` })).status);
    expect(statuses.slice(0, 10).every((s) => s === 401)).toBe(true);
    expect(statuses.at(-1)).toBe(429);
  });

  it('cannot dodge rate limits with a spoofed X-Forwarded-For behind the proxy', async () => {
    const proxied = createApp({ dbPath: ':memory:', env: { APP_SECRET: 'x', TRUST_PROXY: 'true' } });
    const srv = createServer(async (req, res) => void (await proxied.handle(req, res)));
    const url = await new Promise((resolve) => srv.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${srv.address().port}`)));
    const statuses = [];
    for (let i = 0; i < 32; i++) {
      const res = await fetch(`${url}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'whereibeen', 'X-Forwarded-For': `10.0.${i}.1, 203.0.113.7` },
        body: JSON.stringify({ email: 'target@example.com', password: `guess-${i}` }),
      });
      statuses.push(res.status);
    }
    srv.close();
    proxied.close();
    // The proxy-appended address (rightmost) is used, so the per-IP limit still applies.
    expect(statuses.slice(10).every((s) => s === 429)).toBe(true);
  });

  it('ignores malformed cookies from other apps on the same host', async () => {
    const c = client();
    await c.post('/api/auth/login', { email: 'admin@example.com', password: 'correct horse' });
    const session = c.jar.get('wib_session');
    const res = await fetch(`${base}/api/me`, { headers: { cookie: `other=%E0%A4; wib_session=${session}` } });
    expect(res.status).toBe(200);
  });

  it('sends security headers, no-store HTML and immutable assets; blocks path traversal', async () => {
    const html = await fetch(`${base}/some/spa/route`);
    expect(html.headers.get('content-security-policy')).toContain("frame-ancestors 'none'");
    expect(html.headers.get('x-frame-options')).toBe('DENY');
    expect(html.headers.get('cache-control')).toBe('no-cache, no-store, must-revalidate');
    const asset = await fetch(`${base}/assets/app-abc123.js`);
    expect(asset.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${base}/assets/..%2f..%2fpackage.json`)).status).toBe(404);
    const api = await fetch(`${base}/api/config`);
    expect(api.headers.get('cache-control')).toBe('no-store');
  });
});
