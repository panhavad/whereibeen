import { brandMark, icons } from '../icons.js';
import { footerHtml, bindChrome, bindUserMenu, tourButtonHtml, userButtonHtml, avatarHtml } from './shared.js';
import { VERSION_SHORT } from '../../core/version.js';
import { apiDelete, apiGet, apiPatch, apiPost, apiPut } from '../../core/api.js';
import { loadConfig } from '../../core/config.js';
import { escapeHtml, formatDay, normalizeSearch } from '../../core/util.js';
import { confirmDialog, openModal } from '../modal.js';
import { toast } from '../toast.js';
import { copyText } from '../account.js';
import { autoStartTour } from '../tour.js';
import { gsap, REDUCED } from '../motion.js';

const day = (ms) => (ms ? formatDay(new Date(ms).toISOString().slice(0, 10)) : '—');
const isoDay = (ms) => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
const when = (ms) => (ms ? new Date(ms).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'Never');

const field = ({ id, label, icon, type = 'text', value = '', placeholder = '', extra = '', autocomplete = 'off' }) => `
  <div class="field"><label for="${id}">${label}</label>
    <div class="input-wrap">${icons[icon]}<input class="input" id="${id}" type="${type}" value="${escapeHtml(value)}" placeholder="${escapeHtml(placeholder)}" autocomplete="${autocomplete}" ${extra} /></div>
  </div>`;

function userStatus(u) {
  if (u.role === 'admin') return { key: 'active', label: 'Administrator', tone: 'chip-accent' };
  if (!u.approved) return { key: 'pending', label: 'Pending approval', tone: 'chip-warn' };
  if (u.lockReason === 'expired') return { key: 'expired', label: `Expired ${day(u.expiresAt)}`, tone: 'chip-danger' };
  if (u.expiresAt) return { key: 'active', label: `Until ${day(u.expiresAt)}`, tone: 'chip-ok' };
  return { key: 'active', label: 'Active', tone: 'chip-ok' };
}

function busy(btn, on) {
  if (!btn) return;
  btn.disabled = on;
  btn.classList.toggle('is-busy', on);
}

export function renderAdmin(root, app) {
  const me = app.profile();
  const tabFromHash = () => new URLSearchParams(location.hash.split('?')[1] || '').get('tab');
  const ui = { tab: ['users', 'licenses', 'settings'].includes(tabFromHash()) ? tabFromHash() : 'users', users: [], licenses: [], filter: 'all', search: '' };

  root.innerHTML = `
  <header class="nav" data-nav>
    <a class="brand" href="#/globe" aria-label="WhereIBeen">${brandMark('nav')}<span class="brand-name">Where<b>I</b>Been</span></a>
    <div class="nav-actions">
      <button class="version-pill" data-act="about" title="About this version" aria-label="Version ${VERSION_SHORT}, about and updates">${VERSION_SHORT}</button>
      <button class="btn btn-ghost btn-sm" data-act="globe">${icons.globe} <span class="hide-mobile">My globe</span></button>
      ${tourButtonHtml()}
      ${userButtonHtml(me)}
    </div>
  </header>
  <main class="admin">
    <section class="admin-head">
      <span class="eyebrow"><span class="eyebrow-badge">Admin</span> Manage this WhereIBeen</span>
      <h1>Administration</h1>
      <div class="segmented admin-tabs" role="tablist" data-tabs>
        <button type="button" data-tab="users" aria-pressed="false">${icons.users} Users <span class="count-badge hidden" data-pending></span></button>
        <button type="button" data-tab="licenses" aria-pressed="false">${icons.key} License keys</button>
        <button type="button" data-tab="settings" aria-pressed="false">${icons.settings} Settings</button>
      </div>
    </section>
    <section class="admin-panel" data-panel aria-live="polite"></section>
  </main>
  ${footerHtml()}`;

  bindChrome(root, app);
  bindUserMenu(root, app);
  const $ = (s) => root.querySelector(s);
  const panel = $('[data-panel]');
  panel.addEventListener('click', (e) => ui.tab === 'licenses' && onLicenseClick(e));

  root.addEventListener('click', (e) => {
    if (e.target.closest('[data-act="globe"]')) app.navigate('globe', e);
    const tab = e.target.closest('[data-tab]')?.dataset.tab;
    if (tab && tab !== ui.tab) {
      ui.tab = tab;
      history.replaceState(null, '', `${location.pathname}#/admin${tab === 'users' ? '' : `?tab=${tab}`}`);
      show();
    }
  });

  async function show() {
    root.querySelectorAll('[data-tab]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.tab === ui.tab)));
    panel.innerHTML = '<div class="admin-loading"><span class="boot-orbit"><span></span></span></div>';
    try {
      if (ui.tab === 'users') await showUsers();
      else if (ui.tab === 'licenses') await showLicenses();
      else await showSettings();
    } catch (err) {
      panel.innerHTML = `<div class="empty"><div class="empty-art">${icons.alert}</div><h3>Could not load</h3><p>${escapeHtml(err.message)}</p></div>`;
    }
    if (!REDUCED) gsap.from(panel.children, { y: 16, opacity: 0, duration: 0.5, stagger: 0.04, ease: 'expo.out' });
  }

  /* ------------------------------------------------------------ users */
  async function loadUsers() {
    ui.users = (await apiGet('/api/admin/users')).users;
    const pending = ui.users.filter((u) => !u.approved).length;
    const badge = $('[data-pending]');
    badge.textContent = String(pending);
    badge.classList.toggle('hidden', !pending);
  }

  function usersHtml() {
    const q = normalizeSearch(ui.search);
    const rows = ui.users.filter((u) => {
      const s = userStatus(u).key;
      if (ui.filter !== 'all' && s !== ui.filter) return false;
      return !q || normalizeSearch(`${u.name} ${u.email}`).includes(q);
    });
    return rows.length
      ? rows
          .map((u) => {
            const s = userStatus(u);
            return `<article class="user-row card" data-user-id="${u.id}">
              ${avatarHtml({ name: u.name, picture: u.picture }, 40)}
              <div class="user-main"><strong>${escapeHtml(u.name)}${u.id === me.id ? ' <span class="muted">(you)</span>' : ''}</strong><span class="muted">${escapeHtml(u.email)}</span></div>
              <div class="user-tags">
                <span class="chip ${s.tone}">${escapeHtml(s.label)}</span>
                ${u.totpEnabled ? `<span class="chip" title="Two-factor authentication on">${icons.shield} 2FA</span>` : ''}
                ${u.google ? '<span class="chip">Google</span>' : ''}
              </div>
              <div class="user-meta muted">Last sign-in<br>${escapeHtml(when(u.lastLoginAt))}</div>
              <div class="user-actions">
                ${!u.approved ? `<button class="btn btn-primary btn-sm" data-approve="${u.id}">${icons.userCheck} Approve</button>` : ''}
                <button class="btn btn-glass btn-sm" data-manage="${u.id}">${icons.settings} Manage</button>
              </div>
            </article>`;
          })
          .join('')
      : `<p class="muted admin-empty">No users match.</p>`;
  }

  async function showUsers() {
    await loadUsers();
    panel.innerHTML = `
      <div class="admin-toolbar">
        <label class="search">${icons.search}<input class="input" type="search" placeholder="Search name or email" value="${escapeHtml(ui.search)}" data-user-search aria-label="Search users" /></label>
        <div class="segmented" data-user-filter>
          ${['all', 'pending', 'expired', 'active'].map((f) => `<button type="button" data-v="${f}" aria-pressed="${ui.filter === f}">${f[0].toUpperCase() + f.slice(1)}</button>`).join('')}
        </div>
        <button class="btn btn-primary btn-sm" data-add-user>${icons.userPlus} Add user</button>
      </div>
      <div class="user-list" data-user-list>${usersHtml()}</div>`;
    const list = panel.querySelector('[data-user-list]');
    panel.querySelector('[data-user-search]').addEventListener('input', (e) => {
      ui.search = e.target.value;
      list.innerHTML = usersHtml();
    });
    panel.querySelector('[data-user-filter]').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (!b) return;
      ui.filter = b.dataset.v;
      panel.querySelectorAll('[data-user-filter] button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
      list.innerHTML = usersHtml();
    });
    panel.querySelector('[data-add-user]').addEventListener('click', openAddUser);
    list.addEventListener('click', async (e) => {
      const approve = e.target.closest('[data-approve]');
      if (approve) {
        busy(approve, true);
        try {
          const { user } = await apiPatch(`/api/admin/users/${approve.dataset.approve}`, { approved: true });
          toast({ type: 'success', title: `${user.name} approved`, message: 'They can use WhereIBeen now.', icon: 'userCheck' });
          await showUsers();
        } catch (err) {
          toast({ type: 'error', title: 'Could not approve', message: err.message });
          busy(approve, false);
        }
        return;
      }
      const manage = e.target.closest('[data-manage]');
      if (manage) openManageUser(ui.users.find((u) => u.id === Number(manage.dataset.manage)));
    });
  }

  function showSecret(title, label, secret, note) {
    openModal({
      title,
      width: 480,
      body: `<p class="muted">${escapeHtml(note)}</p>
        <div class="secret-box"><span class="field-label">${escapeHtml(label)}</span><code class="mono">${escapeHtml(secret)}</code></div>`,
      footer: `<button class="btn btn-glass" data-copy>${icons.copy} Copy</button><span class="spacer"></span><button class="btn btn-primary" data-close>Done</button>`,
    }).el.addEventListener('click', (e) => e.target.closest('[data-copy]') && copyText(secret, `${label} copied`));
  }

  function openAddUser() {
    const modal = openModal({
      title: 'Add a user',
      subtitle: 'The account is approved immediately. The user must change the password at first sign-in.',
      width: 560,
      body: `<form data-add novalidate>
        <div class="field-row">
          ${field({ id: 'nu-name', label: 'Name', icon: 'user', placeholder: 'Alex Rivera' })}
          ${field({ id: 'nu-email', label: 'Email', icon: 'mail', type: 'email', placeholder: 'alex@example.com' })}
        </div>
        <div class="field-row">
          <div class="field"><label for="nu-role">Role</label><div class="input-wrap">${icons.users}<select class="select" id="nu-role"><option value="user">Normal user</option><option value="admin">Administrator</option></select></div></div>
          ${field({ id: 'nu-expires', label: 'Expires on (optional)', icon: 'calendar', type: 'date' })}
        </div>
        ${field({ id: 'nu-password', label: 'Temporary password (optional)', icon: 'lock', type: 'text', placeholder: 'Leave empty to generate one' })}
        <p class="field-error" data-error role="alert"></p></form>`,
      footer: `<span class="spacer"></span><button class="btn btn-ghost" data-close>Cancel</button><button class="btn btn-primary" data-save>${icons.userPlus} Add user</button>`,
    });
    const save = async () => {
      const btn = modal.$('[data-save]');
      busy(btn, true);
      try {
        const expires = modal.$('#nu-expires').value;
        const res = await apiPost('/api/admin/users', {
          name: modal.$('#nu-name').value,
          email: modal.$('#nu-email').value,
          role: modal.$('#nu-role').value,
          expiresAt: expires ? Date.parse(`${expires}T23:59:59`) : null,
          password: modal.$('#nu-password').value || undefined,
        });
        modal.close();
        await showUsers();
        if (res.temporaryPassword) showSecret('User added', 'Temporary password', res.temporaryPassword, `Share this with ${res.user.email}. It is shown only once; they will set their own password at first sign-in.`);
        else toast({ type: 'success', title: `${res.user.name} added`, icon: 'userPlus' });
      } catch (err) {
        modal.$('[data-error]').textContent = err.message;
        busy(btn, false);
      }
    };
    modal.$('[data-save]').addEventListener('click', save);
    modal.$('[data-add]').addEventListener('submit', (e) => (e.preventDefault(), save()));
  }

  function openManageUser(u) {
    if (!u) return;
    const self = u.id === me.id;
    const s = userStatus(u);
    const modal = openModal({
      title: u.name,
      subtitle: u.email,
      width: 640,
      body: `
        <div class="detail-grid">
          <div class="detail-row"><span>Status</span><strong><span class="chip ${s.tone}">${escapeHtml(s.label)}</span></strong></div>
          <div class="detail-row"><span>Role</span><strong>${u.role === 'admin' ? 'Administrator' : 'Normal user'}</strong></div>
          <div class="detail-row"><span>Two-factor</span><strong>${u.totpEnabled ? 'On' : 'Off'}</strong></div>
          <div class="detail-row"><span>Joined</span><strong>${escapeHtml(when(u.createdAt))}</strong></div>
          <div class="detail-row"><span>Last sign-in</span><strong>${escapeHtml(when(u.lastLoginAt))}</strong></div>
        </div>
        ${self ? '<p class="muted">This is your own account. Manage your password and two-factor authentication from Account & security.</p>' : ''}
        ${!self && u.role !== 'admin' ? `
        <section class="sec-block">
          <h3>${icons.calendar} Expiration</h3>
          <p class="muted">${u.expiresAt ? `Expires on <b>${escapeHtml(day(u.expiresAt))}</b>.` : 'This account never expires.'} When it expires the user can still sign in, but everything is disabled until it is renewed or a license key is entered.</p>
          <div class="lock-form">
            <div class="input-wrap">${icons.calendar}<input class="input" type="date" id="mu-expiry" value="${isoDay(u.expiresAt)}" aria-label="Expiration date" /></div>
            <button class="btn btn-glass" data-set-expiry>${icons.check} Set date</button>
          </div>
          <div class="renew-row">
            <span class="muted">Renew:</span>
            ${[30, 90, 365].map((d) => `<button class="btn btn-ghost btn-sm" data-renew="${d}">+${d} days</button>`).join('')}
            <button class="btn btn-ghost btn-sm" data-renew="never">No expiry</button>
          </div>
        </section>` : ''}
        ${self ? '' : `
        <section class="sec-block admin-actions">
          ${!u.approved ? `<button class="btn btn-primary" data-do="approve">${icons.userCheck} Approve</button>` : `<button class="btn btn-ghost" data-do="unapprove">${icons.userX} Revoke approval</button>`}
          <button class="btn btn-glass" data-do="reset-password">${icons.lock} Reset password</button>
          ${u.totpEnabled ? `<button class="btn btn-glass" data-do="reset-2fa">${icons.shield} Reset 2FA</button>` : ''}
          <button class="btn btn-glass" data-do="role">${icons.users} ${u.role === 'admin' ? 'Make normal user' : 'Make administrator'}</button>
          <button class="btn btn-danger" data-do="remove">${icons.trash} Remove user</button>
        </section>`}
        <p class="field-error" data-error role="alert"></p>`,
      footer: '<span class="spacer"></span><button class="btn btn-primary" data-close>Done</button>',
    });

    const run = async (btn, fn) => {
      busy(btn, true);
      modal.$('[data-error]').textContent = '';
      try {
        await fn();
      } catch (err) {
        modal.$('[data-error]').textContent = err.message;
        busy(btn, false);
      }
    };
    const done = async (title, icon) => {
      modal.close();
      toast({ type: 'success', title, icon });
      await showUsers();
    };

    modal.el.addEventListener('click', (e) => {
      const btn = e.target.closest('button');
      if (!btn) return;
      if (btn.matches('[data-set-expiry]')) {
        const v = modal.$('#mu-expiry').value;
        return run(btn, async () => {
          await apiPatch(`/api/admin/users/${u.id}`, { expiresAt: v ? Date.parse(`${v}T23:59:59`) : null });
          await done(v ? `${u.name} expires on ${formatDay(v)}` : `${u.name} never expires`, 'calendar');
        });
      }
      if (btn.dataset.renew) {
        const body = btn.dataset.renew === 'never' ? { expiresAt: null } : { days: Number(btn.dataset.renew) };
        return run(btn, async () => {
          const { user } = await apiPost(`/api/admin/users/${u.id}/renew`, body);
          await done(user.expiresAt ? `Renewed until ${day(user.expiresAt)}` : `${u.name} never expires`, 'calendar');
        });
      }
      const action = btn.dataset.do;
      if (action === 'approve' || action === 'unapprove') {
        return run(btn, async () => {
          await apiPatch(`/api/admin/users/${u.id}`, { approved: action === 'approve' });
          await done(action === 'approve' ? `${u.name} approved` : `${u.name} is waiting for approval again`, action === 'approve' ? 'userCheck' : 'userX');
        });
      }
      if (action === 'reset-password') {
        return run(btn, async () => {
          const res = await apiPost(`/api/admin/users/${u.id}/reset-password`, {});
          modal.close();
          await showUsers();
          showSecret('Password reset', 'Temporary password', res.temporaryPassword, `${u.email} was signed out everywhere and must choose a new password after signing in with this one. It is shown only once.`);
        });
      }
      if (action === 'reset-2fa') {
        return run(btn, async () => {
          await apiPost(`/api/admin/users/${u.id}/reset-2fa`, {});
          await done(`Two-factor authentication reset for ${u.name}`, 'shield');
        });
      }
      if (action === 'role') {
        return run(btn, async () => {
          await apiPatch(`/api/admin/users/${u.id}`, { role: u.role === 'admin' ? 'user' : 'admin' });
          await done(u.role === 'admin' ? `${u.name} is now a normal user` : `${u.name} is now an administrator`, 'users');
        });
      }
      if (action === 'remove') {
        return run(btn, async () => {
          if (!(await confirmDialog({ title: `Remove ${u.name}?`, message: `${u.email} will be deleted and signed out everywhere. Travel data stays only on their own devices.`, confirmLabel: 'Remove user', danger: true }))) return busy(btn, false);
          await apiDelete(`/api/admin/users/${u.id}`);
          await done(`${u.name} removed`, 'trash');
        });
      }
      return undefined;
    });
  }

  /* ------------------------------------------------------------ licenses */
  async function showLicenses() {
    ui.licenses = (await apiGet('/api/admin/licenses')).licenses;
    const statusChip = (l) => (l.status === 'available' ? '<span class="chip chip-ok">Available</span>' : l.status === 'redeemed' ? '<span class="chip chip-accent">Redeemed</span>' : '<span class="chip">Revoked</span>');
    panel.innerHTML = `
      <div class="card license-gen">
        <h3>${icons.key} Generate license keys</h3>
        <p class="muted">Each key can be used once. Redeeming it extends the account by the chosen number of days (from today, or from the current expiry if later).</p>
        <form class="field-row" data-gen novalidate>
          ${field({ id: 'lk-days', label: 'Duration (days)', icon: 'calendar', type: 'number', value: '30', extra: 'min="1" max="36500" required' })}
          ${field({ id: 'lk-count', label: 'How many keys', icon: 'hash', type: 'number', value: '1', extra: 'min="1" max="100" required' })}
          ${field({ id: 'lk-note', label: 'Note (optional)', icon: 'note', placeholder: 'e.g. Spring promo' })}
        </form>
        <div class="renew-row"><span class="muted">Presets:</span>${[7, 30, 90, 365].map((d) => `<button type="button" class="btn btn-ghost btn-sm" data-preset="${d}">${d} days</button>`).join('')}</div>
        <p class="field-error" data-error role="alert"></p>
        <button class="btn btn-primary" data-generate>${icons.sparkles} Generate</button>
      </div>
      <div class="license-list">
        ${ui.licenses.length ? ui.licenses.map((l) => `<article class="license-row card">
            <code class="mono">WIB-•••••-•••••-•••••-${escapeHtml(l.hint)}</code>
            <span>${l.days} days</span>
            ${statusChip(l)}
            <span class="muted">${l.redeemedBy ? `${escapeHtml(l.redeemedBy)} · ${escapeHtml(when(l.redeemedAt))}` : escapeHtml(l.note || `Created ${when(l.createdAt)}`)}</span>
            ${l.status === 'available' ? `<button class="btn btn-ghost btn-sm" data-revoke="${l.id}">${icons.xCircle} Revoke</button>` : '<span></span>'}
          </article>`).join('') : `<div class="empty"><div class="empty-art">${icons.key}</div><h3>No license keys yet</h3><p>Generate keys above and share them with users whose accounts expire.</p></div>`}
      </div>`;

  }

  async function onLicenseClick(e) {
    if (ui.tab !== 'licenses') return;
    const preset = e.target.closest('[data-preset]');
    if (preset) panel.querySelector('#lk-days').value = preset.dataset.preset;
    const gen = e.target.closest('[data-generate]');
    if (gen) {
      busy(gen, true);
      try {
        const res = await apiPost('/api/admin/licenses', { days: Number(panel.querySelector('#lk-days').value), count: Number(panel.querySelector('#lk-count').value), note: panel.querySelector('#lk-note').value });
        await showLicenses();
        const modal = openModal({
          title: `${res.keys.length} license ${res.keys.length === 1 ? 'key' : 'keys'} · ${res.days} days`,
          subtitle: 'Copy them now: for security, full keys are shown only once.',
          width: 560,
          body: `<div class="recovery-codes license-keys mono">${res.keys.map((k) => `<span>${escapeHtml(k)}</span>`).join('')}</div>`,
          footer: `<button class="btn btn-glass" data-copy>${icons.copy} Copy all</button><span class="spacer"></span><button class="btn btn-primary" data-close>Done</button>`,
        });
        modal.$('[data-copy]').addEventListener('click', () => copyText(res.keys.join('\n'), 'License keys copied'));
      } catch (err) {
        panel.querySelector('[data-error]').textContent = err.message;
        busy(gen, false);
      }
    }
    const revoke = e.target.closest('[data-revoke]');
    if (revoke) {
      if (!(await confirmDialog({ title: 'Revoke this key?', message: 'It can no longer be redeemed.', confirmLabel: 'Revoke', danger: true }))) return;
      try {
        await apiDelete(`/api/admin/licenses/${revoke.dataset.revoke}`);
        await showLicenses();
        toast({ title: 'License key revoked', icon: 'xCircle' });
      } catch (err) {
        toast({ type: 'error', title: 'Could not revoke', message: err.message });
      }
    }
  }

  /* ------------------------------------------------------------ settings */
  async function showSettings() {
    const s = await apiGet('/api/admin/settings');
    panel.innerHTML = `
      <div class="card settings-card">
        <div class="settings-head"><h3>${icons.shield} Google single sign-on</h3>
          <span class="chip ${s.ssoEnabled ? 'chip-ok chip-dot' : ''}">${s.ssoEnabled ? 'Enabled' : 'Not configured'}</span></div>
        <p class="muted">Create an OAuth client of type <b>Web application</b> in Google Cloud Console (Google Auth Platform → Clients) and paste its ID and secret here. The secret is stored encrypted on the server and is never sent back to the browser. The same client ID is used for read-only Gmail scanning.</p>
        <form data-settings novalidate>
          ${field({ id: 'st-client-id', label: 'Client ID', icon: 'user', value: s.googleClientId, placeholder: s.envFallback.clientId && !s.googleClientId ? `From environment: ${s.effectiveClientId}` : '1234567890-abc.apps.googleusercontent.com' })}
          ${field({ id: 'st-secret', label: 'Client secret', icon: 'key', type: 'password', placeholder: s.googleClientSecretSet ? 'Saved — leave empty to keep the current secret' : s.envFallback.clientSecret ? 'Using GOOGLE_CLIENT_SECRET from the environment' : 'GOCSPX-…', autocomplete: 'new-password' })}
          ${field({ id: 'st-public-url', label: 'Public URL (optional)', icon: 'globe', value: s.publicUrl, placeholder: 'https://travel.example.com — detected automatically when empty' })}
          <div class="copy-rows">
            <div class="copy-row"><span class="field-label">Authorized JavaScript origin</span><code class="mono">${escapeHtml(s.javascriptOrigin)}</code><button type="button" class="btn btn-ghost btn-sm" data-copy="${escapeHtml(s.javascriptOrigin)}">${icons.copy}</button></div>
            <div class="copy-row"><span class="field-label">Authorized redirect URI</span><code class="mono">${escapeHtml(s.redirectUri)}</code><button type="button" class="btn btn-ghost btn-sm" data-copy="${escapeHtml(s.redirectUri)}">${icons.copy}</button></div>
          </div>
          <p class="field-error" data-error role="alert"></p>
          <div class="settings-actions">
            ${s.googleClientSecretSet ? `<button type="button" class="btn btn-ghost" data-clear-secret>${icons.trash} Remove saved secret</button>` : ''}
            <span class="spacer"></span>
            <button type="submit" class="btn btn-primary">${icons.check} Save settings</button>
          </div>
        </form>
      </div>`;
    const form = panel.querySelector('[data-settings]');
    form.addEventListener('click', (e) => {
      const c = e.target.closest('[data-copy]');
      if (c) copyText(c.dataset.copy, 'Copied');
    });
    const save = async (body, btn) => {
      busy(btn, true);
      try {
        await apiPut('/api/admin/settings', body);
        await loadConfig();
        toast({ type: 'success', title: 'Settings saved', icon: 'settings' });
        await showSettings();
      } catch (err) {
        form.querySelector('[data-error]').textContent = err.message;
        busy(btn, false);
      }
    };
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      save({ googleClientId: form.querySelector('#st-client-id').value, googleClientSecret: form.querySelector('#st-secret').value, publicUrl: form.querySelector('#st-public-url').value }, form.querySelector('[type="submit"]'));
    });
    form.querySelector('[data-clear-secret]')?.addEventListener('click', async (e) => {
      if (await confirmDialog({ title: 'Remove the client secret?', message: 'Google single sign-on stops working until a new secret is saved.', confirmLabel: 'Remove', danger: true })) save({ googleClientSecret: null }, e.target.closest('button'));
    });
  }

  show();
  const cancelTour = autoStartTour('admin', me, { delay: 1400, isConnected: () => root.isConnected });
  if (cancelTour) app.onCleanup(cancelTour);
}
