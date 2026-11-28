import { brandMark, googleLogo, icons } from '../icons.js';
import { VERSION_SHORT } from '../../core/version.js';
import { getConfig, loadConfig } from '../../core/config.js';
import { apiPost } from '../../core/api.js';
import { bindChrome, footerHtml } from './shared.js';
import { gsap, REDUCED } from '../motion.js';

const SSO_ERRORS = {
  sso_not_configured: 'Google sign-in has not been set up yet. An administrator can add the client ID and secret in Settings.',
  state_mismatch: 'The Google sign-in could not be verified. Please try again.',
  access_denied: 'Google sign-in was cancelled.',
  email_not_verified: 'Your Google account email is not verified.',
  token_exchange_failed: 'Google rejected the sign-in. Check the client ID, secret and redirect URI in Settings.',
  userinfo_failed: 'Could not read your Google profile. Please try again.',
  google_unreachable: 'Could not reach Google. Please try again.',
  google_error: 'Google reported an error during sign-in.',
};

function hashParams() {
  return new URLSearchParams(location.hash.split('?')[1] || '');
}

const field = ({ id, label, icon, type = 'text', autocomplete, placeholder = '', extra = '' }) => `
  <div class="field"><label for="${id}">${label}</label>
    <div class="input-wrap">${icons[icon]}<input class="input" id="${id}" name="${id}" type="${type}" autocomplete="${autocomplete}" placeholder="${placeholder}" ${extra} /></div>
  </div>`;

export function renderLogin(root, app) {
  const cfg = getConfig();
  // The boot-time config can be stale (e.g. the first account was created since): re-check.
  const seen = `${cfg.setupRequired}|${cfg.googleSso}`;
  loadConfig().then((c) => root.isConnected && `${c.setupRequired}|${c.googleSso}` !== seen && app.refresh());
  const params = hashParams();
  let mode = params.get('mode') === 'register' || cfg.setupRequired ? 'register' : 'signin';
  let mfaToken = params.get('mfa') || '';

  root.innerHTML = `
  <header class="nav" data-nav>
    <a class="brand" href="#/" aria-label="WhereIBeen home">${brandMark('nav')}<span class="brand-name">Where<b>I</b>Been</span></a>
    <div class="nav-actions">
      <button class="version-pill" data-act="about" title="About this version" aria-label="Version ${VERSION_SHORT}, about and updates">${VERSION_SHORT}</button>
      <button class="btn btn-ghost btn-sm" data-act="demo">${icons.play} <span class="hide-mobile">Live demo</span></button>
    </div>
  </header>
  <main class="auth">
    <section class="card auth-card" data-card>
      <div class="auth-head">${brandMark('auth')}<div><h1 data-title></h1><p class="muted" data-sub></p></div></div>
      ${cfg.setupRequired ? `<div class="setup-note auth-note">${icons.shield} <span>No accounts exist yet. <b>The first account you create becomes the administrator.</b></span></div>` : ''}
      <div class="segmented auth-tabs" role="tablist" data-tabs>
        <button type="button" data-mode="signin" aria-pressed="false">Sign in</button>
        <button type="button" data-mode="register" aria-pressed="false">Create account</button>
      </div>
      <form class="auth-form" data-form novalidate>
        <div data-name>${field({ id: 'au-name', label: 'Your name', icon: 'user', autocomplete: 'name', placeholder: 'Alex Rivera' })}</div>
        ${field({ id: 'au-email', label: 'Email', icon: 'mail', type: 'email', autocomplete: 'email', placeholder: 'you@example.com', extra: 'required' })}
        ${field({ id: 'au-password', label: 'Password', icon: 'lock', type: 'password', autocomplete: 'current-password', placeholder: 'At least 8 characters', extra: 'required minlength="8"' })}
        <div data-confirm>${field({ id: 'au-confirm', label: 'Confirm password', icon: 'lock', type: 'password', autocomplete: 'new-password', placeholder: 'Repeat the password' })}</div>
        <p class="field-error" data-error role="alert"></p>
        <button class="btn btn-primary btn-lg auth-submit" type="submit" data-submit></button>
      </form>
      <form class="auth-form hidden" data-mfa-form novalidate>
        <p class="muted">Open your authenticator app and enter the 6-digit code for WhereIBeen. You can also use one of your recovery codes.</p>
        ${field({ id: 'au-code', label: 'Authentication code', icon: 'shield', autocomplete: 'one-time-code', placeholder: '123 456', extra: 'inputmode="numeric" required' })}
        <p class="field-error" data-mfa-error role="alert"></p>
        <button class="btn btn-primary btn-lg auth-submit" type="submit">${icons.check} Verify and sign in</button>
        <button class="btn btn-ghost btn-sm" type="button" data-mfa-cancel>Use a different account</button>
      </form>
      <div class="auth-sso" data-sso>
        <div class="auth-divider"><span>or</span></div>
        <a class="btn btn-google btn-lg" href="/api/auth/google/start" data-google>${googleLogo} Continue with Google</a>
      </div>
      <p class="auth-foot muted" data-foot></p>
    </section>
  </main>
  ${footerHtml()}`;

  bindChrome(root, app);
  const $ = (s) => root.querySelector(s);
  const form = $('[data-form]');
  const mfaForm = $('[data-mfa-form]');
  const error = $('[data-error]');

  if (!cfg.googleSso) $('[data-sso]').classList.add('hidden');
  const ssoError = params.get('error');
  if (ssoError) error.textContent = SSO_ERRORS[ssoError] || 'Google sign-in failed. Please try again.';

  const setMode = (m) => {
    mode = m;
    const register = m === 'register';
    $('[data-title]').textContent = register ? 'Create your account' : 'Welcome back';
    $('[data-sub]').textContent = register ? (cfg.setupRequired ? 'Set up the administrator account for this WhereIBeen.' : 'New accounts are activated by an administrator.') : 'Sign in to open your travel globe.';
    $('[data-name]').classList.toggle('hidden', !register);
    $('[data-confirm]').classList.toggle('hidden', !register);
    $('#au-password').setAttribute('autocomplete', register ? 'new-password' : 'current-password');
    $('[data-submit]').innerHTML = register ? `${icons.userPlus} Create account` : `${icons.arrowRight} Sign in`;
    root.querySelectorAll('[data-tabs] button').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.mode === m)));
    $('[data-foot]').textContent = register ? 'Your travel log stays on your device. The server only stores your account.' : 'Forgot your password? Ask your administrator to reset it.';
    if (!ssoError) error.textContent = '';
  };

  const showMfa = (token) => {
    mfaToken = token;
    form.classList.add('hidden');
    $('[data-tabs]').classList.add('hidden');
    $('[data-sso]').classList.add('hidden');
    mfaForm.classList.remove('hidden');
    $('[data-title]').textContent = 'Two-factor authentication';
    $('[data-sub]').textContent = 'One more step to keep your account safe.';
    $('#au-code').focus();
  };

  $('[data-tabs]').addEventListener('click', (e) => {
    const b = e.target.closest('[data-mode]');
    if (b) setMode(b.dataset.mode);
  });

  const busy = (btn, on) => {
    btn.disabled = on;
    btn.classList.toggle('is-busy', on);
  };

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    const email = $('#au-email').value.trim();
    const password = $('#au-password').value;
    if (!email || !password) return void (error.textContent = 'Enter your email and password.');
    if (mode === 'register') {
      if (password.length < 8) return void (error.textContent = 'Use at least 8 characters for the password.');
      if (password !== $('#au-confirm').value) return void (error.textContent = 'The passwords do not match.');
    }
    const btn = $('[data-submit]');
    busy(btn, true);
    try {
      const res = mode === 'register' ? await apiPost('/api/auth/register', { email, password, name: $('#au-name').value.trim() }) : await apiPost('/api/auth/login', { email, password });
      if (res.mfaRequired) showMfa(res.mfaToken);
      else await app.completeSignIn(res.user, e);
    } catch (err) {
      error.textContent = err.message;
    } finally {
      busy(btn, false);
    }
  });

  mfaForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const out = $('[data-mfa-error]');
    out.textContent = '';
    const btn = mfaForm.querySelector('[type="submit"]');
    busy(btn, true);
    try {
      const res = await apiPost('/api/auth/2fa', { mfaToken, code: $('#au-code').value });
      await app.completeSignIn(res.user, e);
    } catch (err) {
      out.textContent = err.message;
      if (err.code === 'mfa_expired') setTimeout(() => app.navigate('login'), 1800);
    } finally {
      busy(btn, false);
    }
  });

  $('[data-mfa-cancel]').addEventListener('click', () => {
    history.replaceState(null, '', `${location.pathname}#/login`);
    app.refresh();
  });

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="demo"]')) app.startDemo(e);
  });

  setMode(mode);
  if (mfaToken) showMfa(mfaToken);
  if (!REDUCED) gsap.from($('[data-card]'), { y: 40, opacity: 0, duration: 0.9, ease: 'expo.out' });
  if (!mfaToken) requestAnimationFrame(() => (mode === 'register' && !cfg.setupRequired ? $('#au-name') : $('#au-email')).focus({ preventScroll: true }));
  // Strip one-shot values (SSO error, MFA token) from the address bar.
  if (ssoError || params.get('mfa')) history.replaceState(null, '', `${location.pathname}#/login`);
}
