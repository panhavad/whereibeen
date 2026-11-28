import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDatabase, transaction } from './db.js';
import {
  MIN_PASSWORD,
  createSealer,
  hashPassword,
  newLicenseKey,
  newTotpSecret,
  normalizeLicenseKey,
  normalizeRecoveryCode,
  otpauthUrl,
  randomToken,
  recoveryCodes,
  sha256,
  temporaryPassword,
  verifyDummyPassword,
  verifyPassword,
  verifyTotp,
} from './crypto.js';

const DAY = 86400000;
const SESSION_TTL = 30 * DAY;
const MFA_TTL = 5 * 60 * 1000;
const OAUTH_TTL = 10 * 60 * 1000;
const SESSION_COOKIE = 'wib_session';
const OAUTH_COOKIE = 'wib_oauth';
const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,255}\.[^\s@]{2,}$/;
const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO = 'https://openidconnect.googleapis.com/v1/userinfo';

export class HttpError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code || 'error';
  }
}

const bad = (message, code = 'invalid') => new HttpError(400, message, code);

/* ------------------------------------------------------------ HTTP helpers */

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i <= 0) continue;
    const raw = part.slice(i + 1).trim();
    // Malformed values set by other apps on the same host must not break authentication.
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(raw);
    } catch {
      out[part.slice(0, i).trim()] = raw;
    }
  }
  return out;
}

function cookie(name, value, { maxAge, secure, httpOnly = true, path = '/' } = {}) {
  const parts = [`${name}=${encodeURIComponent(value)}`, `Path=${path}`, 'SameSite=Lax'];
  if (httpOnly) parts.push('HttpOnly');
  if (secure) parts.push('Secure');
  if (maxAge !== undefined) parts.push(`Max-Age=${Math.floor(maxAge / 1000)}`);
  return parts.join('; ');
}

function addCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, value) : value);
}

function sendJson(res, status, body) {
  const json = JSON.stringify(body ?? {});
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(json);
}

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

async function readJson(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) throw new HttpError(413, 'Request body too large.', 'too_large');
    chunks.push(chunk);
  }
  if (!size) return {};
  try {
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    return body && typeof body === 'object' && !Array.isArray(body) ? body : {};
  } catch {
    throw bad('Malformed JSON body.');
  }
}

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Fixed-window rate limiter kept in memory (one process serves the app). */
function createLimiter() {
  const hits = new Map();
  return (key, max, windowMs, now = Date.now()) => {
    const entry = hits.get(key);
    if (!entry || entry.reset <= now) {
      hits.set(key, { count: 1, reset: now + windowMs });
      if (hits.size > 10000) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k);
      return;
    }
    entry.count += 1;
    if (entry.count > max) throw new HttpError(429, 'Too many attempts. Please wait a few minutes and try again.', 'rate_limited');
  };
}

/* ------------------------------------------------------------ app */

/**
 * Creates the account / admin API. `handle(req, res)` resolves to true when it served the
 * request (everything under /api plus /config.json), so it can sit in front of a static server
 * in production and inside Vite's dev server.
 */
export function createApp({ dataDir = './data', dbPath, env = process.env, now = () => Date.now(), fetchImpl = globalThis.fetch } = {}) {
  const db = openDatabase(dbPath || join(dataDir, 'whereibeen.db'));
  const sealer = createSealer(env.APP_SECRET || loadOrCreateSecret(dataDir, dbPath));
  const trustProxy = /^(1|true|yes)$/i.test(env.TRUST_PROXY || '');
  const limit = createLimiter();

  /* ---------- settings */
  const getSetting = (key) => db.prepare('SELECT value FROM settings WHERE key = ?').get(key)?.value ?? null;
  const setSetting = (key, value) =>
    value === null || value === undefined
      ? db.prepare('DELETE FROM settings WHERE key = ?').run(key)
      : db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, String(value));

  const google = () => {
    const sealed = getSetting('google_client_secret');
    return {
      clientId: getSetting('google_client_id') || env.GOOGLE_CLIENT_ID || '',
      clientSecret: (sealed && safeOpen(sealed)) || env.GOOGLE_CLIENT_SECRET || '',
      fromEnv: !getSetting('google_client_id') && !!env.GOOGLE_CLIENT_ID,
    };
  };
  function safeOpen(sealed) {
    try {
      return sealer.open(sealed);
    } catch {
      return null;
    }
  }

  function baseUrl(req) {
    const configured = getSetting('public_url') || env.PUBLIC_URL;
    if (configured) return configured.replace(/\/+$/, '');
    const proto = (trustProxy && String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim()) || (req.socket?.encrypted ? 'https' : 'http');
    const host = (trustProxy && String(req.headers['x-forwarded-host'] || '').split(',')[0].trim()) || req.headers.host || 'localhost';
    return `${proto}://${host}`;
  }
  const isSecure = (req) => baseUrl(req).startsWith('https://');
  // Behind one trusted proxy the real client is the address that proxy appended (the rightmost
  // X-Forwarded-For entry); anything to its left is client-controlled and must not be trusted.
  const clientIp = (req) => (trustProxy && String(req.headers['x-forwarded-for'] || '').split(',').pop().trim()) || req.socket?.remoteAddress || 'unknown';
  const redirectUri = (req) => `${baseUrl(req)}/api/auth/google/callback`;

  /* ---------- users */
  const userById = (id) => db.prepare('SELECT * FROM users WHERE id = ?').get(id);
  const userByEmail = (email) => db.prepare('SELECT * FROM users WHERE email = ?').get(email);
  const userCount = () => db.prepare('SELECT COUNT(*) AS n FROM users').get().n;
  const adminCount = () => db.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").get().n;

  function lockReason(u, at = now()) {
    if (u.role === 'admin') return null;
    if (!u.approved) return 'pending';
    if (u.expires_at && at >= u.expires_at) return 'expired';
    return null;
  }

  function publicUser(u, { admin = false } = {}) {
    const reason = lockReason(u);
    const out = {
      id: u.id,
      email: u.email,
      name: u.name || u.email.split('@')[0],
      picture: u.picture || '',
      role: u.role,
      approved: !!u.approved,
      expiresAt: u.expires_at || null,
      locked: !!reason,
      lockReason: reason,
      totpEnabled: !!u.totp_enabled,
      mustChangePassword: !!u.must_change_password,
      hasPassword: !!u.password_hash,
      google: !!u.google_sub,
      googleSub: u.google_sub || null,
      createdAt: u.created_at,
    };
    if (admin) Object.assign(out, { approvedAt: u.approved_at || null, lastLoginAt: u.last_login_at || null });
    return out;
  }

  /** The very first account becomes the administrator; everyone else waits for approval. */
  function createUser({ email, name, passwordHash = null, googleSub = null, picture = '', approvedByAdmin = false, mustChangePassword = false, role = 'user', expiresAt = null, emailVerified = false }) {
    return transaction(db, () => {
      const first = userCount() === 0;
      const finalRole = first ? 'admin' : role;
      const approved = first || approvedByAdmin || finalRole === 'admin';
      const at = now();
      const { lastInsertRowid } = db
        .prepare(
          `INSERT INTO users (email, name, password_hash, google_sub, picture, role, approved, approved_at, expires_at, must_change_password, email_verified, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(email, name, passwordHash, googleSub, picture, finalRole, approved ? 1 : 0, approved ? at : null, finalRole === 'admin' ? null : expiresAt, mustChangePassword ? 1 : 0, emailVerified || googleSub ? 1 : 0, at);
      return userById(Number(lastInsertRowid));
    });
  }

  /* ---------- sessions */
  function startSession(req, res, user) {
    const token = randomToken();
    const at = now();
    db.prepare('INSERT INTO sessions (token_hash, user_id, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?, ?)').run(
      sha256(token),
      user.id,
      at,
      at + SESSION_TTL,
      at,
      str(req.headers['user-agent'], 200),
    );
    db.prepare('UPDATE users SET last_login_at = ? WHERE id = ?').run(at, user.id);
    db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(at);
    addCookie(res, cookie(SESSION_COOKIE, token, { maxAge: SESSION_TTL, secure: isSecure(req) }));
    return token;
  }

  function currentSession(req) {
    const token = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!token) return null;
    const row = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha256(token));
    if (!row || row.expires_at < now()) return null;
    const user = userById(row.user_id);
    if (!user) return null;
    // Sliding expiry: active sessions stay signed in; idle ones end after SESSION_TTL.
    if (now() - row.last_seen_at > 60000) db.prepare('UPDATE sessions SET last_seen_at = ?, expires_at = ? WHERE token_hash = ?').run(now(), now() + SESSION_TTL, row.token_hash);
    return { user, tokenHash: row.token_hash };
  }

  function requireUser(req, { allowMustChange = false } = {}) {
    const s = currentSession(req);
    if (!s) throw new HttpError(401, 'Please sign in.', 'unauthenticated');
    if (s.user.must_change_password && !allowMustChange) throw new HttpError(403, 'Set a new password first.', 'password_change_required');
    return s;
  }

  function requireAdmin(req) {
    const s = requireUser(req);
    if (s.user.role !== 'admin') throw new HttpError(403, 'Administrator access required.', 'forbidden');
    return s;
  }

  function startMfa(user) {
    const token = randomToken();
    db.prepare('DELETE FROM pending_mfa WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO pending_mfa (token_hash, user_id, expires_at) VALUES (?, ?, ?)').run(sha256(token), user.id, now() + MFA_TTL);
    return token;
  }

  /** Accepts a current authenticator code (replay-protected) or an unused recovery code. */
  function checkSecondFactor(user, code) {
    const secret = safeOpen(user.totp_secret);
    if (secret) {
      const step = verifyTotp(secret, code, { now: now(), lastStep: user.totp_last_step });
      if (step !== null) {
        db.prepare('UPDATE users SET totp_last_step = ? WHERE id = ?').run(step, user.id);
        return true;
      }
    }
    const normalized = normalizeRecoveryCode(code);
    if (normalized.length !== 10) return false;
    const codes = JSON.parse(user.recovery_codes || '[]');
    const hash = sha256(normalized);
    if (!codes.includes(hash)) return false;
    db.prepare('UPDATE users SET recovery_codes = ? WHERE id = ?').run(JSON.stringify(codes.filter((c) => c !== hash)), user.id);
    return true;
  }

  function validatePassword(password) {
    if (typeof password !== 'string' || password.length < MIN_PASSWORD) throw bad(`Use at least ${MIN_PASSWORD} characters for the password.`, 'weak_password');
    if (password.length > 200) throw bad('That password is too long.', 'weak_password');
  }

  function validateEmail(email) {
    const e = str(email, 254).toLowerCase();
    if (!EMAIL_RE.test(e)) throw bad('Enter a valid email address.', 'invalid_email');
    return e;
  }

  function parseExpiry(value) {
    if (value === null || value === '' || value === undefined) return null;
    const ms = typeof value === 'number' ? value : Date.parse(value);
    if (!Number.isFinite(ms)) throw bad('Invalid expiration date.', 'invalid_expiry');
    return ms;
  }

  function targetUser(id, actor) {
    const user = userById(Number(id));
    if (!user) throw new HttpError(404, 'User not found.', 'not_found');
    return { user, self: user.id === actor.id };
  }

  /* ---------- license keys */
  function redeemLicense(user, key) {
    const normalized = normalizeLicenseKey(key);
    if (normalized.length !== 20) throw bad('That does not look like a license key (WIB-XXXXX-XXXXX-XXXXX-XXXXX).', 'invalid_license');
    return transaction(db, () => {
      const lic = db.prepare('SELECT * FROM licenses WHERE key_hash = ?').get(sha256(normalized));
      if (!lic || lic.revoked_at) throw bad('This license key is not valid.', 'invalid_license');
      if (lic.redeemed_at) throw bad('This license key has already been used.', 'license_used');
      const fresh = userById(user.id);
      // Keys extend time-limited accounts; they cannot approve an account or shorten an unlimited one.
      if (!fresh.approved) throw bad('Your account must be approved by an administrator before a license key can be used.', 'not_approved');
      if (!fresh.expires_at) throw bad('Your account does not expire, so it does not need a license key.', 'not_needed');
      const base = Math.max(now(), fresh.expires_at);
      const expiresAt = base + lic.days * DAY;
      db.prepare('UPDATE users SET expires_at = ? WHERE id = ?').run(expiresAt, user.id);
      db.prepare('UPDATE licenses SET redeemed_by = ?, redeemed_email = ?, redeemed_at = ? WHERE id = ?').run(user.id, user.email, now(), lic.id);
      return { days: lic.days, expiresAt };
    });
  }

  /* ---------- routes */
  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const re = new RegExp(`^${pattern.replace(/:(\w+)/g, (_, k) => (keys.push(k), '([^/]+)'))}$`);
    routes.push({ method, re, keys, handler });
  };

  route('GET', '/api/health', () => ({ ok: true }));

  const publicConfig = () => {
    const g = google();
    return {
      googleClientId: g.clientId,
      googleRedirectUri: env.GOOGLE_REDIRECT_URI || '',
      googleSso: !!(g.clientId && g.clientSecret),
      setupRequired: userCount() === 0,
      registrationOpen: true,
    };
  };
  route('GET', '/api/config', publicConfig);
  route('GET', '/config.json', publicConfig);

  route('GET', '/api/me', ({ req }) => ({ user: publicUser(requireUser(req, { allowMustChange: true }).user) }));

  route('POST', '/api/auth/register', async ({ req, res, body }) => {
    limit(`register|${clientIp(req)}`, 10, 60 * 60 * 1000, now());
    const email = validateEmail(body.email);
    const name = str(body.name, 80) || email.split('@')[0];
    validatePassword(body.password);
    if (userByEmail(email)) throw new HttpError(409, 'An account with this email already exists. Sign in instead.', 'email_taken');
    const user = createUser({ email, name, passwordHash: hashPassword(body.password) });
    startSession(req, res, user);
    return { user: publicUser(user) };
  });

  route('POST', '/api/auth/login', async ({ req, res, body }) => {
    const email = str(body.email, 254).toLowerCase();
    limit(`login|${clientIp(req)}|${email}`, 10, 15 * 60 * 1000, now());
    // Per-account ceiling as well, so rotating source addresses cannot brute-force a password.
    limit(`login-account|${email}`, 30, 15 * 60 * 1000, now());
    const user = email && userByEmail(email);
    const ok = user?.password_hash ? verifyPassword(String(body.password || ''), user.password_hash) : (verifyDummyPassword(String(body.password || '')), false);
    if (!ok) throw new HttpError(401, 'Incorrect email or password.', 'invalid_credentials');
    if (user.totp_enabled) return { mfaRequired: true, mfaToken: startMfa(user) };
    startSession(req, res, user);
    return { user: publicUser(userById(user.id)) };
  });

  route('POST', '/api/auth/2fa', async ({ req, res, body }) => {
    limit(`mfa|${clientIp(req)}`, 15, 15 * 60 * 1000, now());
    const pending = db.prepare('SELECT * FROM pending_mfa WHERE token_hash = ?').get(sha256(str(body.mfaToken, 100)));
    if (!pending || pending.expires_at < now()) throw new HttpError(401, 'The sign-in took too long. Please start again.', 'mfa_expired');
    const user = userById(pending.user_id);
    // Per-account ceiling across all MFA tokens (fresh tokens must not reset the guess budget).
    if (user) limit(`mfa-account|${user.id}`, 10, 15 * 60 * 1000, now());
    if (!user || !checkSecondFactor(user, body.code)) {
      db.prepare('UPDATE pending_mfa SET attempts = attempts + 1 WHERE token_hash = ?').run(pending.token_hash);
      if (pending.attempts + 1 >= 5) db.prepare('DELETE FROM pending_mfa WHERE token_hash = ?').run(pending.token_hash);
      throw new HttpError(401, 'That code is not valid. Check your authenticator app and try again.', 'invalid_code');
    }
    db.prepare('DELETE FROM pending_mfa WHERE token_hash = ?').run(pending.token_hash);
    startSession(req, res, user);
    return { user: publicUser(userById(user.id)) };
  });

  route('POST', '/api/auth/logout', ({ req, res }) => {
    const s = currentSession(req);
    if (s) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(s.tokenHash);
    addCookie(res, cookie(SESSION_COOKIE, '', { maxAge: 0, secure: isSecure(req) }));
    return { ok: true };
  });

  /* ---------- Google SSO (authorization code flow, secret stays on the server) */
  route('GET', '/api/auth/google/start', ({ req, res }) => {
    const g = google();
    if (!g.clientId || !g.clientSecret) return redirect(res, '/#/login?error=sso_not_configured');
    const state = randomToken(24);
    db.prepare('DELETE FROM oauth_states WHERE expires_at < ?').run(now());
    db.prepare('INSERT INTO oauth_states (state_hash, expires_at) VALUES (?, ?)').run(sha256(state), now() + OAUTH_TTL);
    addCookie(res, cookie(OAUTH_COOKIE, state, { maxAge: OAUTH_TTL, secure: isSecure(req) }));
    const params = new URLSearchParams({
      client_id: g.clientId,
      redirect_uri: redirectUri(req),
      response_type: 'code',
      scope: 'openid email profile',
      state,
      prompt: 'select_account',
    });
    return redirect(res, `${GOOGLE_AUTH}?${params}`);
  });

  route('GET', '/api/auth/google/callback', async ({ req, res, url }) => {
    const fail = (code) => redirect(res, `/#/login?error=${encodeURIComponent(code)}`);
    const state = url.searchParams.get('state') || '';
    const cookieState = parseCookies(req.headers.cookie)[OAUTH_COOKIE] || '';
    addCookie(res, cookie(OAUTH_COOKIE, '', { maxAge: 0, secure: isSecure(req) }));
    const stored = state && db.prepare('SELECT * FROM oauth_states WHERE state_hash = ?').get(sha256(state));
    if (stored) db.prepare('DELETE FROM oauth_states WHERE state_hash = ?').run(stored.state_hash);
    if (!stored || stored.expires_at < now() || state !== cookieState) return fail('state_mismatch');
    if (url.searchParams.get('error')) return fail(url.searchParams.get('error') === 'access_denied' ? 'access_denied' : 'google_error');
    const g = google();
    if (!g.clientId || !g.clientSecret) return fail('sso_not_configured');

    let profile;
    try {
      const tokenRes = await fetchImpl(GOOGLE_TOKEN, {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ code: url.searchParams.get('code') || '', client_id: g.clientId, client_secret: g.clientSecret, redirect_uri: redirectUri(req), grant_type: 'authorization_code' }),
      });
      if (!tokenRes.ok) return fail('token_exchange_failed');
      const tokens = await tokenRes.json();
      const infoRes = await fetchImpl(GOOGLE_USERINFO, { headers: { Authorization: `Bearer ${tokens.access_token}` } });
      if (!infoRes.ok) return fail('userinfo_failed');
      profile = await infoRes.json();
    } catch {
      return fail('google_unreachable');
    }
    if (!profile?.sub || !profile.email || profile.email_verified === false) return fail('email_not_verified');

    const email = String(profile.email).toLowerCase();
    let user = db.prepare('SELECT * FROM users WHERE google_sub = ?').get(String(profile.sub)) || userByEmail(email);
    if (user && !user.google_sub) {
      if (!user.email_verified) {
        // Google just proved who owns this address, while the existing password account never
        // did: whoever registered it may not be the owner, so its credentials are reset.
        db.prepare("UPDATE users SET password_hash = NULL, totp_enabled = 0, totp_secret = NULL, recovery_codes = '[]', totp_last_step = -1, must_change_password = 0 WHERE id = ?").run(user.id);
        db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
      }
      db.prepare('UPDATE users SET google_sub = ?, email_verified = 1, picture = COALESCE(NULLIF(picture, \'\'), ?) WHERE id = ?').run(String(profile.sub), str(profile.picture, 500), user.id);
      user = userById(user.id);
    }
    if (!user) user = createUser({ email, name: str(profile.name, 80) || email.split('@')[0], googleSub: String(profile.sub), picture: str(profile.picture, 500) });
    if (user.totp_enabled) return redirect(res, `/#/login?mfa=${encodeURIComponent(startMfa(user))}`);
    startSession(req, res, user);
    return redirect(res, '/#/');
  });

  /* ---------- own account */
  route('POST', '/api/account/password', ({ req, res, body }) => {
    const { user, tokenHash } = requireUser(req, { allowMustChange: true });
    validatePassword(body.newPassword);
    if (user.password_hash && !user.must_change_password && !verifyPassword(String(body.currentPassword || ''), user.password_hash)) {
      throw new HttpError(401, 'Your current password is incorrect.', 'invalid_credentials');
    }
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 0 WHERE id = ?').run(hashPassword(body.newPassword), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ? AND token_hash != ?').run(user.id, tokenHash);
    return { user: publicUser(userById(user.id)) };
  });

  route('POST', '/api/account/2fa/setup', ({ req }) => {
    const { user } = requireUser(req);
    if (user.totp_enabled) throw new HttpError(409, 'Two-factor authentication is already on.', 'already_enabled');
    const secret = newTotpSecret();
    db.prepare('UPDATE users SET totp_secret = ?, totp_last_step = -1 WHERE id = ?').run(sealer.seal(secret), user.id);
    return { secret, otpauthUrl: otpauthUrl({ secret, account: user.email }) };
  });

  route('POST', '/api/account/2fa/enable', ({ req, body }) => {
    limit(`mfa-enable|${clientIp(req)}`, 15, 15 * 60 * 1000, now());
    const { user } = requireUser(req);
    if (user.totp_enabled) throw new HttpError(409, 'Two-factor authentication is already on.', 'already_enabled');
    const secret = safeOpen(user.totp_secret);
    const step = secret && verifyTotp(secret, body.code, { now: now() });
    if (step === null || step === undefined || step === false) throw bad('That code is not valid. Check the time on your phone and try again.', 'invalid_code');
    const codes = recoveryCodes();
    db.prepare('UPDATE users SET totp_enabled = 1, totp_last_step = ?, recovery_codes = ? WHERE id = ?').run(step, JSON.stringify(codes.map((c) => sha256(normalizeRecoveryCode(c)))), user.id);
    return { user: publicUser(userById(user.id)), recoveryCodes: codes };
  });

  route('POST', '/api/account/2fa/disable', ({ req, body }) => {
    limit(`mfa-disable|${clientIp(req)}`, 15, 15 * 60 * 1000, now());
    const { user } = requireUser(req);
    if (!user.totp_enabled) return { user: publicUser(user) };
    if (!checkSecondFactor(user, body.code)) throw bad('That code is not valid.', 'invalid_code');
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = '[]', totp_last_step = -1 WHERE id = ?").run(user.id);
    return { user: publicUser(userById(user.id)) };
  });

  route('POST', '/api/account/license', ({ req, body }) => {
    const { user } = requireUser(req);
    limit(`license|${user.id}`, 10, 15 * 60 * 1000, now());
    if (user.role === 'admin') throw bad('Administrator accounts do not expire.', 'not_needed');
    const result = redeemLicense(user, body.key);
    return { user: publicUser(userById(user.id)), ...result };
  });

  /* ---------- administration */
  route('GET', '/api/admin/users', ({ req }) => {
    requireAdmin(req);
    const users = db.prepare('SELECT * FROM users ORDER BY approved ASC, created_at DESC').all();
    return { users: users.map((u) => publicUser(u, { admin: true })) };
  });

  route('POST', '/api/admin/users', ({ req, body }) => {
    requireAdmin(req);
    const email = validateEmail(body.email);
    if (userByEmail(email)) throw new HttpError(409, 'A user with this email already exists.', 'email_taken');
    const generated = body.password ? null : temporaryPassword();
    const password = body.password || generated;
    validatePassword(password);
    const role = body.role === 'admin' ? 'admin' : 'user';
    const user = createUser({
      email,
      name: str(body.name, 80) || email.split('@')[0],
      passwordHash: hashPassword(password),
      approvedByAdmin: true,
      mustChangePassword: true,
      emailVerified: true,
      role,
      expiresAt: parseExpiry(body.expiresAt),
    });
    return { user: publicUser(user, { admin: true }), temporaryPassword: generated };
  });

  route('PATCH', '/api/admin/users/:id', ({ req, params, body }) => {
    const { user: actor } = requireAdmin(req);
    const { user, self } = targetUser(params.id, actor);
    if ('name' in body) db.prepare('UPDATE users SET name = ? WHERE id = ?').run(str(body.name, 80), user.id);
    if ('approved' in body) {
      if (self) throw bad('You cannot change your own approval.', 'self');
      db.prepare('UPDATE users SET approved = ?, approved_at = ? WHERE id = ?').run(body.approved ? 1 : 0, body.approved ? now() : null, user.id);
    }
    if ('role' in body) {
      const role = body.role === 'admin' ? 'admin' : 'user';
      if (self) throw bad('You cannot change your own role.', 'self');
      if (user.role === 'admin' && role === 'user' && adminCount() <= 1) throw bad('There must always be at least one administrator.', 'last_admin');
      db.prepare("UPDATE users SET role = ?, approved = CASE WHEN ? = 'admin' THEN 1 ELSE approved END, expires_at = CASE WHEN ? = 'admin' THEN NULL ELSE expires_at END WHERE id = ?").run(role, role, role, user.id);
    }
    if ('expiresAt' in body) {
      if (self) throw bad('You cannot set an expiration date for your own account.', 'self');
      if (userById(user.id).role === 'admin') throw bad('Administrator accounts do not expire.', 'admin_no_expiry');
      db.prepare('UPDATE users SET expires_at = ? WHERE id = ?').run(parseExpiry(body.expiresAt), user.id);
    }
    return { user: publicUser(userById(user.id), { admin: true }) };
  });

  route('POST', '/api/admin/users/:id/renew', ({ req, params, body }) => {
    const { user: actor } = requireAdmin(req);
    const { user, self } = targetUser(params.id, actor);
    if (self || user.role === 'admin') throw bad('Administrator accounts do not expire.', 'admin_no_expiry');
    let expiresAt = null;
    if (body.days !== undefined && body.days !== null) {
      const days = Number(body.days);
      if (!Number.isInteger(days) || days < 1 || days > 36500) throw bad('Renew for 1 to 36500 days.', 'invalid_days');
      expiresAt = Math.max(now(), user.expires_at || 0) + days * DAY;
    } else if (body.expiresAt) expiresAt = parseExpiry(body.expiresAt);
    db.prepare('UPDATE users SET expires_at = ? WHERE id = ?').run(expiresAt, user.id);
    return { user: publicUser(userById(user.id), { admin: true }) };
  });

  route('POST', '/api/admin/users/:id/reset-password', ({ req, params, body }) => {
    const { user: actor } = requireAdmin(req);
    const { user, self } = targetUser(params.id, actor);
    if (self) throw bad('Change your own password from Account security.', 'self');
    const generated = body.password ? null : temporaryPassword();
    const password = body.password || generated;
    validatePassword(password);
    db.prepare('UPDATE users SET password_hash = ?, must_change_password = 1 WHERE id = ?').run(hashPassword(password), user.id);
    db.prepare('DELETE FROM sessions WHERE user_id = ?').run(user.id);
    return { user: publicUser(userById(user.id), { admin: true }), temporaryPassword: generated };
  });

  route('POST', '/api/admin/users/:id/reset-2fa', ({ req, params }) => {
    const { user: actor } = requireAdmin(req);
    const { user, self } = targetUser(params.id, actor);
    if (self) throw bad('Manage your own two-factor authentication from Account security.', 'self');
    db.prepare("UPDATE users SET totp_enabled = 0, totp_secret = NULL, recovery_codes = '[]', totp_last_step = -1 WHERE id = ?").run(user.id);
    return { user: publicUser(userById(user.id), { admin: true }) };
  });

  route('DELETE', '/api/admin/users/:id', ({ req, params }) => {
    const { user: actor } = requireAdmin(req);
    const { user, self } = targetUser(params.id, actor);
    if (self) throw bad('You cannot remove your own account.', 'self');
    if (user.role === 'admin' && adminCount() <= 1) throw bad('There must always be at least one administrator.', 'last_admin');
    db.prepare('DELETE FROM users WHERE id = ?').run(user.id);
    return { ok: true };
  });

  route('GET', '/api/admin/licenses', ({ req }) => {
    requireAdmin(req);
    const rows = db.prepare('SELECT l.*, u.email AS created_email FROM licenses l LEFT JOIN users u ON u.id = l.created_by ORDER BY l.created_at DESC').all();
    return {
      licenses: rows.map((l) => ({
        id: l.id,
        hint: l.key_hint,
        days: l.days,
        note: l.note,
        createdAt: l.created_at,
        createdBy: l.created_email || null,
        redeemedBy: l.redeemed_email || null,
        redeemedAt: l.redeemed_at || null,
        revokedAt: l.revoked_at || null,
        status: l.revoked_at ? 'revoked' : l.redeemed_at ? 'redeemed' : 'available',
      })),
    };
  });

  route('POST', '/api/admin/licenses', ({ req, body }) => {
    const { user: actor } = requireAdmin(req);
    const days = Number(body.days);
    const count = Number(body.count ?? 1);
    if (!Number.isInteger(days) || days < 1 || days > 36500) throw bad('Choose a duration between 1 and 36500 days.', 'invalid_days');
    if (!Number.isInteger(count) || count < 1 || count > 100) throw bad('Generate between 1 and 100 keys at a time.', 'invalid_count');
    const note = str(body.note, 120);
    const keys = transaction(db, () =>
      Array.from({ length: count }, () => {
        const key = newLicenseKey();
        db.prepare('INSERT INTO licenses (key_hash, key_hint, days, note, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)').run(
          sha256(normalizeLicenseKey(key)),
          key.slice(-5),
          days,
          note,
          actor.id,
          now(),
        );
        return key;
      }),
    );
    return { keys, days };
  });

  route('DELETE', '/api/admin/licenses/:id', ({ req, params }) => {
    requireAdmin(req);
    const lic = db.prepare('SELECT * FROM licenses WHERE id = ?').get(Number(params.id));
    if (!lic) throw new HttpError(404, 'License not found.', 'not_found');
    if (lic.redeemed_at) throw bad('This key has already been redeemed.', 'license_used');
    db.prepare('UPDATE licenses SET revoked_at = ? WHERE id = ?').run(now(), lic.id);
    return { ok: true };
  });

  const adminSettings = (req) => {
    const g = google();
    return {
      googleClientId: getSetting('google_client_id') || '',
      googleClientSecretSet: !!getSetting('google_client_secret'),
      envFallback: { clientId: !!env.GOOGLE_CLIENT_ID, clientSecret: !!env.GOOGLE_CLIENT_SECRET },
      effectiveClientId: g.clientId,
      ssoEnabled: !!(g.clientId && g.clientSecret),
      publicUrl: getSetting('public_url') || '',
      redirectUri: redirectUri(req),
      javascriptOrigin: baseUrl(req),
    };
  };
  route('GET', '/api/admin/settings', ({ req }) => (requireAdmin(req), adminSettings(req)));

  route('PUT', '/api/admin/settings', ({ req, body }) => {
    requireAdmin(req);
    if ('googleClientId' in body) {
      const id = str(body.googleClientId, 200);
      if (id && !/^[\w.-]+\.apps\.googleusercontent\.com$/.test(id)) throw bad('The client ID should end with .apps.googleusercontent.com.', 'invalid_client_id');
      setSetting('google_client_id', id || null);
    }
    // The secret is write-only: an empty string keeps the stored value, null removes it.
    if (body.googleClientSecret === null) setSetting('google_client_secret', null);
    else if (typeof body.googleClientSecret === 'string' && body.googleClientSecret.trim()) setSetting('google_client_secret', sealer.seal(body.googleClientSecret.trim().slice(0, 200)));
    if ('publicUrl' in body) {
      const url = str(body.publicUrl, 300).replace(/\/+$/, '');
      if (url && !/^https?:\/\/[^\s/]+$/.test(url)) throw bad('Public URL must look like https://travel.example.com (no path).', 'invalid_url');
      setSetting('public_url', url || null);
    }
    return adminSettings(req);
  });

  /* ---------- dispatcher */
  async function handle(req, res) {
    const url = new URL(req.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/') && url.pathname !== '/config.json') return false;
    try {
      const method = req.method === 'HEAD' ? 'GET' : req.method;
      const candidates = routes.filter((r) => r.re.test(url.pathname));
      if (!candidates.length) throw new HttpError(404, 'Not found.', 'not_found');
      const match = candidates.find((r) => r.method === method);
      if (!match) throw new HttpError(405, 'Method not allowed.', 'method_not_allowed');
      if (method !== 'GET') checkCsrf(req);
      const params = Object.fromEntries(match.keys.map((k, i) => [k, decodeURIComponent(match.re.exec(url.pathname)[i + 1])]));
      const body = method === 'GET' ? {} : await readJson(req);
      const result = await match.handler({ req, res, url, params, body });
      if (!res.writableEnded) sendJson(res, 200, result);
    } catch (err) {
      if (res.writableEnded) return true;
      if (err instanceof HttpError) sendJson(res, err.status, { error: err.code, message: err.message });
      else {
        console.error('[api]', err);
        sendJson(res, 500, { error: 'server_error', message: 'Something went wrong on the server.' });
      }
    }
    return true;
  }

  /**
   * Mutating requests must be same-origin JSON calls: browsers cannot send a custom header or a
   * JSON content type cross-site without a CORS preflight (which this API never approves).
   */
  function checkCsrf(req) {
    if (req.headers['x-requested-with'] !== 'whereibeen') throw new HttpError(403, 'Cross-site request blocked.', 'csrf');
    const origin = req.headers.origin;
    if (origin && origin !== 'null') {
      const allowed = new Set([baseUrl(req)]);
      if (req.headers.host) allowed.add(`http://${req.headers.host}`).add(`https://${req.headers.host}`);
      if (!allowed.has(origin)) throw new HttpError(403, 'Cross-site request blocked.', 'csrf');
    }
  }

  return { handle, db, close: () => db.close() };
}

/** Key for encrypting secrets at rest: APP_SECRET, or a random key kept next to the database. */
function loadOrCreateSecret(dataDir, dbPath) {
  if (dbPath === ':memory:') return 'memory-only';
  const file = join(dataDir, 'secret.key');
  if (existsSync(file)) return readFileSync(file, 'utf8').trim();
  mkdirSync(dataDir, { recursive: true });
  const secret = randomToken(48);
  writeFileSync(file, secret, { mode: 0o600 });
  return secret;
}
