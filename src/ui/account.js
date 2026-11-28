import qrcode from 'qrcode-generator';
import { apiPost } from '../core/api.js';
import { applyUser, refreshSession } from '../core/session.js';
import { store } from '../core/store.js';
import { escapeHtml, formatDay } from '../core/util.js';
import { icons } from './icons.js';
import { openModal } from './modal.js';
import { toast } from './toast.js';

const day = (ms) => formatDay(new Date(ms).toISOString().slice(0, 10));

export function accountStatus(p = store.profile) {
  if (!p || p.mode !== 'account') return { label: 'Demo', tone: '' };
  if (p.role === 'admin') return { label: 'Administrator', tone: 'chip-accent' };
  if (p.lockReason === 'pending') return { label: 'Waiting for approval', tone: 'chip-warn' };
  if (p.lockReason === 'expired') return { label: `Expired ${day(p.expiresAt)}`, tone: 'chip-danger' };
  if (p.expiresAt) return { label: `Active until ${day(p.expiresAt)}`, tone: 'chip-ok' };
  return { label: 'Active', tone: 'chip-ok' };
}

const field = ({ id, label, icon, type = 'text', autocomplete = 'off', placeholder = '', extra = '' }) => `
  <div class="field"><label for="${id}">${label}</label>
    <div class="input-wrap">${icons[icon]}<input class="input" id="${id}" type="${type}" autocomplete="${autocomplete}" placeholder="${placeholder}" ${extra} /></div>
  </div>`;

function busy(btn, on) {
  btn.disabled = on;
  btn.classList.toggle('is-busy', on);
}

/** Redeems a license key for the signed-in user; returns true on success. */
export async function redeemLicense(key, app, errorEl) {
  try {
    const res = await apiPost('/api/account/license', { key });
    await applyUser(res.user);
    toast({ type: 'success', title: 'Account reactivated', message: `License added ${res.days} days · active until ${day(res.expiresAt)}.`, icon: 'key' });
    app?.refresh();
    return true;
  } catch (err) {
    if (errorEl) errorEl.textContent = err.message;
    else toast({ type: 'error', title: 'License not accepted', message: err.message });
    return false;
  }
}

/* ------------------------------------------------------------ lock banner */

/** Banner shown above the (greyed-out) app while an account is pending or expired. */
export function lockBannerHtml(p = store.profile) {
  if (!p || p.mode !== 'account' || !p.locked) return '';
  if (p.lockReason === 'pending') {
    return `<section class="lock-banner card" role="status">
      <div class="lock-icon">${icons.clock}</div>
      <div class="lock-copy"><h2>Waiting for administrator approval</h2>
        <p class="muted">You're signed in as <b>${escapeHtml(p.email)}</b>. An administrator needs to approve your account before you can use WhereIBeen. This page unlocks automatically once you're approved.</p></div>
      <div class="lock-actions"><button class="btn btn-glass" data-lock="check">${icons.refresh} Check again</button></div>
    </section>`;
  }
  return `<section class="lock-banner card" role="status">
    <div class="lock-icon danger">${icons.lock}</div>
    <div class="lock-copy"><h2>Your account expired on ${escapeHtml(day(p.expiresAt))}</h2>
      <p class="muted">Enter a license key to reactivate it, or ask your administrator to renew your account. Your travel log is safe and comes back as soon as the account is active.</p>
      <form class="lock-form" data-lock-form novalidate>
        <div class="input-wrap">${icons.key}<input class="input mono" id="lock-license" placeholder="WIB-XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" aria-label="License key" /></div>
        <button class="btn btn-primary" type="submit">${icons.check} Reactivate</button>
      </form>
      <p class="field-error" data-lock-error role="alert"></p></div>
  </section>`;
}

export function bindLockBanner(root, app) {
  const banner = root.querySelector('.lock-banner');
  if (!banner) return;
  banner.addEventListener('click', async (e) => {
    const btn = e.target.closest('[data-lock="check"]');
    if (!btn) return;
    busy(btn, true);
    const result = await refreshSession();
    busy(btn, false);
    if (result === 'changed') app.refresh();
    else toast({ title: 'Still waiting for approval', icon: 'clock', duration: 3000 });
  });
  banner.querySelector('[data-lock-form]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    busy(btn, true);
    await redeemLicense(banner.querySelector('#lock-license').value, app, banner.querySelector('[data-lock-error]'));
    busy(btn, false);
  });
  // Pending accounts unlock by themselves once an administrator approves them.
  const timer = setInterval(async () => {
    if (document.visibilityState === 'visible' && (await refreshSession()) === 'changed') app.refresh();
  }, 30000);
  app.onCleanup(() => clearInterval(timer));
}

/* ------------------------------------------------------------ password */

export function openForcePasswordChange(app) {
  const modal = openModal({
    title: 'Choose a new password',
    subtitle: 'Your administrator set a temporary password. Pick your own to continue.',
    dismissible: false,
    width: 480,
    body: `<form data-pw novalidate>
      ${field({ id: 'fp-new', label: 'New password', icon: 'lock', type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' })}
      ${field({ id: 'fp-confirm', label: 'Confirm new password', icon: 'lock', type: 'password', autocomplete: 'new-password' })}
      <p class="field-error" data-error role="alert"></p></form>`,
    footer: `<button class="btn btn-ghost" data-signout>${icons.logout} Sign out</button><span class="spacer"></span><button class="btn btn-primary" data-save>${icons.check} Save password</button>`,
  });
  const save = async () => {
    const error = modal.$('[data-error]');
    const next = modal.$('#fp-new').value;
    if (next.length < 8) return void (error.textContent = 'Use at least 8 characters.');
    if (next !== modal.$('#fp-confirm').value) return void (error.textContent = 'The passwords do not match.');
    try {
      const res = await apiPost('/api/account/password', { newPassword: next });
      await applyUser(res.user);
      modal.close();
      toast({ type: 'success', title: 'Password updated', icon: 'lock' });
      app.refresh();
    } catch (err) {
      error.textContent = err.message;
    }
  };
  modal.$('[data-save]').addEventListener('click', save);
  modal.$('[data-pw]').addEventListener('submit', (e) => (e.preventDefault(), save()));
  modal.$('[data-signout]').addEventListener('click', () => {
    modal.close();
    app.menuAction('signout');
  });
}

/* ------------------------------------------------------------ account & security */

export function openAccountSecurity(app) {
  const p = store.profile;
  const status = accountStatus(p);
  const modal = openModal({
    title: 'Account & security',
    subtitle: p.email,
    width: 620,
    body: `
      <div class="detail-grid">
        <div class="detail-row"><span>Name</span><strong>${escapeHtml(p.name)}</strong></div>
        <div class="detail-row"><span>Status</span><strong><span class="chip ${status.tone}">${escapeHtml(status.label)}</span></strong></div>
        <div class="detail-row"><span>Sign-in</span><strong>${[p.hasPassword && 'Password', p.google && 'Google'].filter(Boolean).join(' · ') || 'Password'}</strong></div>
      </div>

      <section class="sec-block">
        <h3>${icons.shield} Two-factor authentication</h3>
        <div data-2fa></div>
      </section>

      <section class="sec-block">
        <h3>${icons.lock} ${p.hasPassword ? 'Change password' : 'Set a password'}</h3>
        <form data-pw novalidate>
          ${p.hasPassword ? field({ id: 'sp-current', label: 'Current password', icon: 'lock', type: 'password', autocomplete: 'current-password' }) : ''}
          <div class="field-row">
            ${field({ id: 'sp-new', label: 'New password', icon: 'key', type: 'password', autocomplete: 'new-password', placeholder: 'At least 8 characters' })}
            ${field({ id: 'sp-confirm', label: 'Confirm', icon: 'key', type: 'password', autocomplete: 'new-password' })}
          </div>
          <p class="field-error" data-pw-error role="alert"></p>
          <button class="btn btn-glass" type="submit">${icons.check} Update password</button>
        </form>
      </section>

      ${p.role === 'admin' || !p.approved || !p.expiresAt ? '' : `<section class="sec-block">
        <h3>${icons.key} License key</h3>
        <p class="muted">Extend or reactivate your account with a key from your administrator.</p>
        <form class="lock-form" data-license novalidate>
          <div class="input-wrap">${icons.key}<input class="input mono" id="sp-license" placeholder="WIB-XXXXX-XXXXX-XXXXX-XXXXX" autocomplete="off" aria-label="License key" /></div>
          <button class="btn btn-glass" type="submit">${icons.check} Apply key</button>
        </form>
        <p class="field-error" data-license-error role="alert"></p>
      </section>`}`,
    footer: '<span class="spacer"></span><button class="btn btn-primary" data-close>Done</button>',
  });

  const box = modal.$('[data-2fa]');
  const render2fa = () => {
    const on = store.profile.totpEnabled;
    box.innerHTML = on
      ? `<p><span class="chip chip-ok chip-dot">On</span> Sign-ins ask for a code from your authenticator app.</p>
         <form class="lock-form" data-2fa-off novalidate>
           <div class="input-wrap">${icons.shield}<input class="input mono" id="sp-off-code" inputmode="numeric" placeholder="Code to turn off" autocomplete="one-time-code" aria-label="Authentication code" /></div>
           <button class="btn btn-ghost" type="submit">Turn off</button>
         </form><p class="field-error" data-2fa-error role="alert"></p>`
      : `<p class="muted">Protect your account with a 6-digit code from an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…).</p>
         <button class="btn btn-primary" data-2fa-setup>${icons.shield} Set up authenticator app</button>`;
  };
  render2fa();

  box.addEventListener('click', async (e) => {
    const setupBtn = e.target.closest('[data-2fa-setup]');
    if (!setupBtn) return;
    busy(setupBtn, true);
    try {
      const { secret, otpauthUrl } = await apiPost('/api/account/2fa/setup');
      const qr = qrcode(0, 'M');
      qr.addData(otpauthUrl);
      qr.make();
      box.innerHTML = `
        <ol class="howto-list">
          <li>Scan this QR code with your authenticator app, or enter the key manually.</li>
          <li>Type the 6-digit code the app shows to confirm.</li>
        </ol>
        <div class="totp-setup">
          <div class="totp-qr" aria-label="QR code for your authenticator app">${qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true })}</div>
          <div class="totp-side">
            <span class="field-label">Setup key</span>
            <code class="mono totp-secret">${escapeHtml(secret.replace(/(.{4})/g, '$1 ').trim())}</code>
            <form class="lock-form" data-2fa-verify novalidate>
              <div class="input-wrap">${icons.shield}<input class="input mono" id="sp-code" inputmode="numeric" placeholder="123456" autocomplete="one-time-code" aria-label="Authentication code" /></div>
              <button class="btn btn-primary" type="submit">${icons.check} Verify</button>
            </form>
            <p class="field-error" data-2fa-error role="alert"></p>
          </div>
        </div>`;
      box.querySelector('#sp-code').focus();
    } catch (err) {
      toast({ type: 'error', title: 'Could not start setup', message: err.message });
      busy(setupBtn, false);
    }
  });

  box.addEventListener('submit', async (e) => {
    e.preventDefault();
    const err = box.querySelector('[data-2fa-error]');
    err.textContent = '';
    const btn = e.target.querySelector('button');
    busy(btn, true);
    try {
      if (e.target.matches('[data-2fa-verify]')) {
        const res = await apiPost('/api/account/2fa/enable', { code: box.querySelector('#sp-code').value });
        await applyUser(res.user);
        box.innerHTML = `
          <p><span class="chip chip-ok chip-dot">On</span> Two-factor authentication is enabled.</p>
          <p class="muted">Save these recovery codes somewhere safe. Each one signs you in once if you lose your phone. They are shown only now.</p>
          <div class="recovery-codes mono">${res.recoveryCodes.map((c) => `<span>${escapeHtml(c)}</span>`).join('')}</div>
          <button class="btn btn-glass btn-sm" data-copy-codes>${icons.copy} Copy codes</button>`;
        box.querySelector('[data-copy-codes]').addEventListener('click', () => copyText(res.recoveryCodes.join('\n'), 'Recovery codes copied'));
        toast({ type: 'success', title: 'Two-factor authentication on', icon: 'shield' });
      } else if (e.target.matches('[data-2fa-off]')) {
        const res = await apiPost('/api/account/2fa/disable', { code: box.querySelector('#sp-off-code').value });
        await applyUser(res.user);
        render2fa();
        toast({ title: 'Two-factor authentication turned off', icon: 'shield' });
      }
    } catch (error) {
      err.textContent = error.message;
      busy(btn, false);
    }
  });

  modal.$('[data-pw]').addEventListener('submit', async (e) => {
    e.preventDefault();
    const error = modal.$('[data-pw-error]');
    error.textContent = '';
    const next = modal.$('#sp-new').value;
    if (next.length < 8) return void (error.textContent = 'Use at least 8 characters.');
    if (next !== modal.$('#sp-confirm').value) return void (error.textContent = 'The passwords do not match.');
    try {
      const res = await apiPost('/api/account/password', { currentPassword: modal.$('#sp-current')?.value || '', newPassword: next });
      await applyUser(res.user);
      e.target.reset();
      toast({ type: 'success', title: 'Password updated', message: 'Other devices were signed out.', icon: 'lock' });
    } catch (err) {
      error.textContent = err.message;
    }
  });

  modal.$('[data-license]')?.addEventListener('submit', async (e) => {
    e.preventDefault();
    const btn = e.target.querySelector('button');
    busy(btn, true);
    if (await redeemLicense(modal.$('#sp-license').value, app, modal.$('[data-license-error]'))) modal.close();
    busy(btn, false);
  });
}

export async function copyText(text, message = 'Copied') {
  try {
    await navigator.clipboard.writeText(text);
    toast({ type: 'success', title: message, icon: 'copy', duration: 2200 });
  } catch {
    toast({ type: 'error', title: 'Copy failed', message: 'Select the text and copy it manually.' });
  }
}
