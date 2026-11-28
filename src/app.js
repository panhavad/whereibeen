import { store, setProfile, replaceAllData, setSetting, exportBackup, importBackup, wipeData, hasAnyData } from './core/store.js';
import { consumeRedirectResult, friendlyAuthMessage, isGoogleConfigured, signOut } from './auth/google.js';
import { getConfig, loadConfig } from './core/config.js';
import { apiPost } from './core/api.js';
import { applyUser, isAccount, isAdmin, isLocked, syncLockClass } from './core/session.js';
import { buildDemoData } from './data/demo.js';
import { download } from './core/util.js';
import { renderLanding } from './ui/views/landing.js';
import { renderLogin } from './ui/views/login.js';
import { renderConnect } from './ui/views/connect.js';
import { renderDashboard } from './ui/views/dashboard.js';
import { renderAdmin } from './ui/views/admin.js';
import { pageTransition, ScrollTrigger, gsap, REDUCED } from './ui/motion.js';
import { openFlightForm, openPlaceForm } from './ui/forms.js';
import { startGmailScan } from './ui/scan.js';
import { importTimelineFiles } from './ui/timelineImport.js';
import { closeAllModals, confirmDialog, openModal } from './ui/modal.js';
import { toast, toastError } from './ui/toast.js';
import { icons } from './ui/icons.js';
import { openAccountSecurity, openForcePasswordChange } from './ui/account.js';
import { shouldAutoStartTour, startTour, stopTour } from './ui/tour.js';

const root = document.getElementById('app');
let cleanups = [];
let currentView = null;
let lastOrigin = null;

const VIEWS = { landing: renderLanding, login: renderLogin, connect: renderConnect, globe: renderDashboard, admin: renderAdmin };
const ROUTES = ['connect', 'globe', 'login', 'admin'];
// Actions that change travel data or use features: blocked while an account is locked.
const LOCKED_ACTIONS = new Set(['sources', 'add-flight', 'add-place', 'units', 'export', 'import', 'wipe']);

function routeFromHash() {
  const h = location.hash.replace(/^#\/?/, '').split('?')[0];
  return ROUTES.includes(h) ? h : '';
}

function resolve(route) {
  if (route === 'login' && (!store.profile || store.profile.mode === 'demo')) return 'login';
  if (!store.profile) return 'landing';
  if (route === 'login') return hasAnyData() ? 'globe' : 'connect';
  if (route === 'admin' && !isAdmin()) return 'globe';
  if (route) return route;
  return hasAnyData() ? 'globe' : 'connect';
}

async function render(route, { force = false } = {}) {
  const view = resolve(route);
  const wanted = view === 'landing' ? '#/' : `#/${view}`;
  // Keep one-shot query values for the login (SSO error / MFA) and admin (tab) screens.
  const keepQuery = (view === 'login' || view === 'admin') && location.hash.startsWith(wanted);
  if (!keepQuery && location.hash !== wanted && !(view === 'landing' && !location.hash)) {
    const params = new URLSearchParams(location.search);
    params.delete('action');
    const qs = params.toString();
    history.replaceState(null, '', `${location.pathname}${qs ? `?${qs}` : ''}${wanted}`);
  }
  if (view === currentView && !force) return;

  const draw = () => {
    cleanups.forEach((fn) => fn());
    cleanups = [];
    stopTour();
    ScrollTrigger.getAll().forEach((t) => t.kill());
    closeAllModals();
    syncLockClass();
    // A fresh host per view drops every listener the previous view attached to it.
    const host = document.createElement('div');
    host.className = 'view';
    root.replaceChildren(host);
    currentView = view;
    VIEWS[view](host, app);
    if (isAccount() && store.profile.mustChangePassword) openForcePasswordChange(app);
  };
  if (currentView === null) draw();
  else await pageTransition(draw, lastOrigin);
  lastOrigin = null;
}

function lockedToast() {
  const p = store.profile;
  if (p?.mustChangePassword) return openForcePasswordChange(app);
  toast({
    type: 'error',
    title: p?.lockReason === 'pending' ? 'Waiting for administrator approval' : 'Your account has expired',
    message: p?.lockReason === 'pending' ? 'You can use WhereIBeen once an administrator approves your account.' : 'Enter a license key or ask your administrator to renew your account.',
    icon: 'lock',
  });
}

/** Wraps a feature so it does nothing (except explain why) while the account is locked. */
const guard = (fn) => (...args) => (isLocked() ? lockedToast() : fn(...args));

function openSetupModal() {
  const admin = isAdmin();
  const modal = openModal({
    title: 'Connect Google',
    subtitle: 'This deployment does not have a Google OAuth client yet.',
    width: 560,
    body: `<p class="muted">${admin ? 'Add the client ID and secret of a Google OAuth web client in Administration → Settings. It enables Google single sign-on and read-only Gmail scanning.' : 'Ask your administrator to add a Google OAuth client in Administration → Settings.'}</p>
      <p class="muted">Meanwhile you can import your Maps Timeline or add trips by hand.</p>`,
    footer: `<button class="btn btn-ghost" data-close>Close</button>${admin ? `<button class="btn btn-primary" data-settings>${icons.settings} Open settings</button>` : ''}`,
  });
  modal.el.addEventListener('click', (e) => {
    if (e.target.closest('[data-settings]')) {
      modal.close();
      app.menuAction('settings');
    }
  });
}

function openAddChooser() {
  const modal = openModal({
    title: 'Add to your travels',
    subtitle: 'Log it by hand or let WhereIBeen find it.',
    width: 620,
    body: `<div class="chooser">
      <button class="chooser-item" data-c="flight"><span class="ico">${icons.plane}</span><strong>Add a flight</strong><span>Any flight, any year</span></button>
      <button class="chooser-item" data-c="place"><span class="ico">${icons.pin}</span><strong>Add a place</strong><span>Cities, road & rail trips</span></button>
      <button class="chooser-item" data-c="scan"><span class="ico">${icons.mail}</span><strong>Scan Gmail</strong><span>Find booking emails</span></button>
      <button class="chooser-item" data-c="timeline"><span class="ico">${icons.map}</span><strong>Import Timeline</strong><span>Google Maps export</span></button>
    </div>`,
  });
  if (!REDUCED) gsap.from(modal.$$('.chooser-item'), { y: 24, opacity: 0, scale: 0.94, stagger: 0.06, duration: 0.6, ease: 'back.out(1.6)' });
  modal.el.addEventListener('click', (e) => {
    const c = e.target.closest('[data-c]')?.dataset.c;
    if (!c) return;
    if (c === 'scan') {
      // Start the consent pop-up while still inside the click.
      modal.close();
      app.scanGmail({});
      return;
    }
    modal.close();
    if (c === 'flight') openFlightForm();
    else if (c === 'place') openPlaceForm();
    else if (c === 'timeline') pickFiles('.json,.zip,application/json,application/zip', true).then((files) => files && importTimelineFiles(files, { onDone: () => app.navigate('globe') }));
  });
}

/** Continues a Gmail scan the user started before being redirected to Google (GOOGLE_REDIRECT_URI). */
async function finishGoogleRedirect({ intent, error }) {
  if (intent.type !== 'gmail' || !isAccount()) return undefined;
  if (error) return toast({ type: 'error', title: 'Gmail not connected', message: friendlyAuthMessage(error), duration: 8000 });
  return app.scanGmail({ since: intent.since || '', includePromotions: !!intent.includePromotions });
}

function pickFiles(accept, multiple = false) {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = accept;
    input.multiple = multiple;
    input.addEventListener('change', () => resolve(input.files?.length ? input.files : null));
    input.click();
  });
}

export const app = {
  profile: () => store.profile,
  units: () => store.data.settings.units,
  onCleanup(fn) {
    cleanups.push(fn);
  },
  navigate(route, event) {
    if (event?.clientX !== undefined && event.clientX !== 0) lastOrigin = { x: event.clientX, y: event.clientY };
    const target = route === 'landing' ? '#/' : `#/${route}`;
    if (location.hash === target) render(route === 'landing' ? '' : route);
    else location.hash = target;
  },
  /** Re-renders the current screen (e.g. after an account was unlocked). */
  refresh() {
    return render(routeFromHash(), { force: true });
  },

  /** Called by the login screen after password / 2FA / registration succeeded. */
  async completeSignIn(user, event) {
    const profile = await applyUser(user);
    loadConfig();
    const first = profile.givenName || profile.name;
    if (profile.lockReason === 'pending') toast({ title: `Welcome, ${first}`, message: 'Your account is waiting for administrator approval.', icon: 'clock', duration: 7000 });
    else if (profile.lockReason === 'expired') toast({ title: `Welcome back, ${first}`, message: 'Your account has expired. Enter a license key to reactivate it.', icon: 'key', duration: 7000 });
    else toast({ title: `Welcome, ${first}!`, message: profile.role === 'admin' ? 'You are signed in as an administrator.' : 'Choose where WhereIBeen should look for your trips.', icon: 'user' });
    app.navigate(hasAnyData() ? 'globe' : 'connect', event);
  },

  /** Google single sign-on runs on the server (authorization code flow). */
  signInWithGoogle(event) {
    if (getConfig().googleSso) location.assign('/api/auth/google/start');
    else app.navigate('login', event);
  },

  async startDemo(event) {
    try {
      await setProfile({ sub: 'demo', name: 'Alex Rivera', givenName: 'Alex', mode: 'demo' });
      syncLockClass();
      if (!hasAnyData()) {
        const demo = await buildDemoData();
        await replaceAllData({ flights: demo.flights, places: demo.places, sources: {}, dismissed: [], settings: { units: 'km' } });
      }
      app.navigate('globe', event);
      if (!shouldAutoStartTour(store.profile, 'globe')) {
        setTimeout(() => toast({ title: 'Welcome to the demo', message: 'Try “Replay journey”, the year filters and the passport below.', icon: 'film', duration: 6500 }), 2200);
      }
    } catch (err) {
      toastError(err, 'Could not start the demo');
    }
  },

  /** Accounts replaced the old "use without an account" mode. */
  continueLocal(event) {
    app.navigate('login', event);
  },

  scanGmail: guard((options = {}) => {
    if (store.profile?.mode === 'demo') {
      toast({ title: 'Sign in to scan your own Gmail', message: 'The demo uses sample data.', icon: 'lock' });
      return app.navigate('login');
    }
    if (!isGoogleConfigured()) return openSetupModal();
    return startGmailScan({ ...options, onDone: () => app.navigate('globe') });
  }),

  openAddChooser: guard(openAddChooser),

  async menuAction(action) {
    if (LOCKED_ACTIONS.has(action) && isLocked()) return lockedToast();
    switch (action) {
      case 'tour':
        return startTour(currentView, { profile: store.profile });
      case 'security':
        return isAccount() ? openAccountSecurity(app) : undefined;
      case 'admin':
        return app.navigate('admin');
      case 'settings':
        location.hash = '#/admin?tab=settings';
        return currentView === 'admin' ? app.refresh() : undefined;
      case 'sources':
        return app.navigate('connect');
      case 'add-flight':
        return openFlightForm();
      case 'add-place':
        return openPlaceForm();
      case 'units':
        await setSetting('units', store.data.settings.units === 'km' ? 'mi' : 'km');
        return toast({ title: `Distances now in ${store.data.settings.units === 'km' ? 'kilometres' : 'miles'}`, icon: 'ruler', duration: 2500 });
      case 'export': {
        const blob = new Blob([JSON.stringify(exportBackup(), null, 2)], { type: 'application/json' });
        download(`whereibeen-backup-${new Date().toISOString().slice(0, 10)}.json`, blob);
        return toast({ title: 'Backup downloaded', message: 'Keep it somewhere safe — it restores everything.', icon: 'download' });
      }
      case 'import': {
        const files = await pickFiles('.json,application/json');
        if (!files) return;
        try {
          const res = await importBackup(JSON.parse(await files[0].text()));
          return toast({ type: 'success', title: 'Backup restored', message: `${res.flights} new flights, ${res.places} places merged.` });
        } catch (err) {
          return toastError(err, 'Could not restore backup');
        }
      }
      case 'wipe': {
        const ok = await confirmDialog({
          title: 'Delete all travel data?',
          message: 'Every flight, place and import on this device will be erased. Export a backup first if you might want it back.',
          confirmLabel: 'Delete everything',
          danger: true,
        });
        if (!ok) return;
        await wipeData();
        toast({ title: 'All data deleted', icon: 'trash' });
        return app.navigate('connect');
      }
      case 'signout': {
        const wasDemo = store.profile?.mode === 'demo';
        if (isAccount()) await apiPost('/api/auth/logout').catch(() => {});
        signOut();
        await setProfile(null);
        syncLockClass();
        toast({ title: wasDemo ? 'Demo closed' : 'Signed out', message: wasDemo ? '' : 'Your travel log stays on this device for your next sign-in.', icon: 'logout' });
        return app.navigate('landing');
      }
      default:
        return undefined;
    }
  },
};

export function startApp() {
  // Strip an OAuth callback (#access_token=…) from the URL before routing reads the hash.
  const redirect = consumeRedirectResult();
  // Read PWA shortcut actions (?action=add-flight) before routing rewrites the URL.
  const action = new URLSearchParams(location.search).get('action');
  window.addEventListener('hashchange', () => render(routeFromHash()));
  render(routeFromHash());
  if (redirect) finishGoogleRedirect(redirect);

  if (action) {
    history.replaceState(null, '', location.pathname + location.hash);
    if (store.profile && !isLocked()) setTimeout(() => (action === 'add-place' ? openPlaceForm() : openFlightForm()), 900);
  }
}
