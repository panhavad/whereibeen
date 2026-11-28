import { BUILD, describeVersion, fetchDeployedVersion, isSameBuild } from './core/version.js';
import { toast } from './ui/toast.js';
import { isTourActive } from './ui/tour.js';

const CHECK_EVERY_MS = 60 * 1000;
const RELOAD_GUARD_KEY = 'wib:reload-for';

let registration = null;
let deferredPrompt = null;
let updateReady = false;
let reloadPending = false;
const listeners = new Set();

function notify() {
  for (const fn of listeners) fn();
}

export function onPwaChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export const isStandalone = () => window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true;
export const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);

export function canInstall() {
  return !!deferredPrompt;
}

export function hasUpdate() {
  return updateReady;
}

export async function promptInstall() {
  if (!deferredPrompt) return false;
  deferredPrompt.prompt();
  const { outcome } = await deferredPrompt.userChoice;
  deferredPrompt = null;
  notify();
  return outcome === 'accepted';
}

/** The user is in the middle of something a reload would throw away. */
export function isBusy(doc = document) {
  return !!doc.querySelector('#modal-root .modal-layer') || doc.body.classList.contains('replaying') || isTourActive();
}

/**
 * Reloads onto the new deployment as soon as nothing is in progress. A reload for the same
 * deployed build happens at most once per tab session, so a stale proxy can't cause a loop.
 */
function reloadWhenIdle(target) {
  const key = target ? `${target.version}|${target.build}|${target.sha}` : 'sw';
  if (target && sessionStorage.getItem(RELOAD_GUARD_KEY) === key) return;
  updateReady = true;
  notify();
  if (reloadPending) return;
  reloadPending = true;
  if (isBusy()) {
    toast({
      type: 'update',
      title: 'Updating to the new version',
      message: target ? `${describeVersion(BUILD)} → ${describeVersion(target)} as soon as you finish.` : 'The app reloads as soon as you finish.',
      duration: 6000,
    });
  }
  const attempt = () => {
    if (isBusy()) return void setTimeout(attempt, 1000);
    try {
      sessionStorage.setItem(RELOAD_GUARD_KEY, key);
    } catch {
      /* storage disabled */
    }
    location.reload();
  };
  attempt();
}

export async function applyUpdate() {
  const deployed = await fetchDeployedVersion();
  try {
    await registration?.update();
  } catch {
    /* offline */
  }
  // With a service worker, the new one activates and onNeedReload reloads the page.
  if (registration && (registration.installing || registration.waiting)) return;
  try {
    sessionStorage.removeItem(RELOAD_GUARD_KEY);
  } catch {
    /* storage disabled */
  }
  reloadWhenIdle(deployed);
}

/** Returns the deployed build and whether it differs from the one running. */
export async function checkForUpdates() {
  const deployed = await fetchDeployedVersion();
  const newer = !!deployed && !isSameBuild(deployed, BUILD);
  if (newer) {
    try {
      await registration?.update();
    } catch {
      /* offline */
    }
    updateReady = true;
  }
  notify();
  return { deployed, newer: newer || updateReady };
}

/** Polls /version.json; a different build triggers a service worker update or a reload. */
async function syncWithServer() {
  if (!navigator.onLine) return;
  const { deployed, newer } = await checkForUpdates();
  if (!newer || !deployed) return;
  if (!registration) return reloadWhenIdle(deployed);
  // Fallback when the service worker does not pick the new build up by itself.
  setTimeout(() => {
    if (!registration.installing && !registration.waiting) reloadWhenIdle(deployed);
  }, 15000);
}

export async function initPwa() {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    notify();
  });
  window.addEventListener('appinstalled', () => {
    deferredPrompt = null;
    notify();
    toast({ type: 'success', title: 'WhereIBeen installed', message: 'Find it on your home screen or app launcher.', icon: 'install' });
  });

  const syncOnline = () => document.documentElement.classList.toggle('is-offline', !navigator.onLine);
  window.addEventListener('online', () => {
    syncOnline();
    toast({ title: 'Back online', icon: 'wifi', duration: 2500 });
    syncWithServer();
  });
  window.addEventListener('offline', () => {
    syncOnline();
    toast({ type: 'offline', title: 'You are offline', message: 'Your saved globe still works. Gmail scanning needs a connection.' });
  });
  syncOnline();

  if (import.meta.env.DEV) return;

  setInterval(syncWithServer, CHECK_EVERY_MS);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') syncWithServer();
  });

  if (!('serviceWorker' in navigator)) {
    syncWithServer();
    return;
  }
  const { registerSW } = await import('virtual:pwa-register');
  registerSW({
    immediate: true,
    // A new service worker activated (skipWaiting): move this tab onto the new build.
    onNeedReload() {
      reloadWhenIdle(null);
    },
    onOfflineReady() {
      toast({ title: 'Ready to work offline', message: 'WhereIBeen now opens even without a connection.', icon: 'cloudCheck', duration: 4000 });
    },
    onRegisteredSW(_url, reg) {
      registration = reg || null;
      syncWithServer();
    },
  });
}
