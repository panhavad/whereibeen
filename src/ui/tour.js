import { icons } from './icons.js';
import { gsap, REDUCED, scrollToTarget, scrollToTop } from './motion.js';

const STORAGE_KEY = 'wib:tour:v1';

/**
 * Guided tour steps per screen. `target` lists selectors in order of preference (the first
 * visible one is highlighted, so desktop and mobile layouts both work); no target = centred card.
 */
export const TOURS = {
  globe: [
    { icon: 'globe', title: 'Welcome to your travel globe', text: 'A quick tour of the main features. It takes under a minute, and you can replay it any time from the help button or the account menu.' },
    { icon: 'chart', target: ['[data-hero-panel]'], title: 'Your world at a glance', text: 'Flights, distance flown, countries and cities. Use the year chips to filter everything on the page by year.', scroll: 'top' },
    { icon: 'target', target: ['.globe-controls'], title: 'Explore the globe', text: 'Zoom, reset the view or toggle rotation. Click a flight arc or an airport on the globe for details.', scroll: 'top' },
    { icon: 'plus', target: ['.nav-actions [data-act="add"]', '.tabbar .tab-add'], title: 'Add trips', text: 'Log a flight or a place by hand, scan Gmail for booking confirmations, or import your Google Maps Timeline.' },
    { icon: 'layers', target: ['.nav-actions [data-act="sources"]', '[data-user]'], title: 'Connect your sources', text: 'Sources (also in the account menu) is where Gmail scanning and Timeline imports live. Everything is processed on this device.' },
    { icon: 'map', target: ['.nav-links', '.tabbar'], title: 'Jump between sections', text: 'Stats, flight log, places and your passport of country stamps are one tap away.' },
    { icon: 'help', target: ['[data-act="tour"]', '[data-user]'], title: 'Replay this tour anytime', text: 'Use this help button (or "Take the tour" in the account menu). The account menu also has backups, units and the app version.' },
  ],
  connect: [
    { icon: 'compass', title: 'Welcome to WhereIBeen', text: 'Let us show you how to fill your globe. You can replay this tour any time from the help button or the account menu.' },
    { icon: 'mail', target: ['[data-source="gmail"]'], title: 'Find flights in Gmail', text: 'Allow read-only Gmail access and WhereIBeen detects airline and travel-agency confirmations. You review every result before it is saved.' },
    { icon: 'map', target: ['[data-source="timeline"]'], title: 'Import Google Maps Timeline', text: 'Export your Timeline from your phone and drop the file here to add the cities you visited.' },
    { icon: 'edit', target: ['[data-source="manual"]'], title: 'Add trips by hand', text: 'Road trips, train rides or flights we could not detect: add them in a few seconds.' },
    { icon: 'globe', target: ['.connect-cta [data-act="globe"]'], title: 'Open your globe', text: 'When you are ready, open the globe to see your stats, flight log and passport.' },
    { icon: 'help', target: ['[data-act="tour"]', '[data-user]'], title: 'Replay this tour anytime', text: 'The help button and the account menu ("Take the tour") bring this guide back whenever you need it.' },
  ],
  admin: [
    { icon: 'settings', title: 'Administration', text: 'Approve new accounts, manage users, generate license keys and configure Google sign-in. A quick tour of the console.' },
    { icon: 'users', target: ['[data-tab="users"]'], title: 'Users', text: 'New sign-ups wait here for approval. Manage opens expiration, renewal, password and two-factor resets, roles and removal.' },
    { icon: 'key', target: ['[data-tab="licenses"]'], title: 'License keys', text: 'Generate single-use keys with any duration. Expired users enter a key to reactivate their own account.' },
    { icon: 'settings', target: ['[data-tab="settings"]'], title: 'Settings', text: 'Add the Google OAuth client ID and secret here to enable Google single sign-on. The secret is stored encrypted on the server.' },
    { icon: 'help', target: ['[data-act="tour"]', '[data-user]'], title: 'Replay this tour anytime', text: 'The help button and "Take the tour" in the account menu bring this guide back.' },
  ],
};

/* ------------------------------------------------------------ persistence */

function readState(storage) {
  try {
    return JSON.parse(storage?.getItem(STORAGE_KEY) || '{}') || {};
  } catch {
    return {};
  }
}

const userKey = (profile) => String(profile?.sub || 'anonymous');

export function hasSeenTour(profile, view, storage = globalThis.localStorage) {
  return !!readState(storage)[userKey(profile)]?.[view];
}

export function markTourSeen(profile, view, storage = globalThis.localStorage) {
  const state = readState(storage);
  state[userKey(profile)] = { ...state[userKey(profile)], [view]: Date.now() };
  try {
    storage?.setItem(STORAGE_KEY, JSON.stringify(state));
  } catch {
    /* private mode / quota: the tour simply shows again next time */
  }
}

/** True when a signed-in user has not completed (or skipped) the tour for this screen yet. */
export function shouldAutoStartTour(profile, view, storage = globalThis.localStorage) {
  return !!profile && !!TOURS[view] && !hasSeenTour(profile, view, storage);
}

/** First selector that matches a visible element. */
export function resolveTarget(selectors = [], doc = globalThis.document) {
  for (const sel of selectors) {
    const el = doc?.querySelector(sel);
    if (!el) continue;
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') return el;
  }
  return null;
}

/* ------------------------------------------------------------ runtime */

let active = null;

export const isTourActive = () => !!active;

export function stopTour() {
  active?.finish(false);
}

/**
 * Starts the tour for a screen. `profile` is used to remember completion.
 * Returns false when no tour exists for the screen.
 */
export function startTour(view, { profile, onFinish } = {}) {
  const steps = TOURS[view];
  if (!steps) return false;
  stopTour();

  const layer = document.createElement('div');
  layer.className = 'tour-layer';
  layer.innerHTML = `
    <div class="tour-shade"></div>
    <div class="tour-spot" aria-hidden="true"></div>
    <section class="tour-card" role="dialog" aria-modal="true" aria-labelledby="tour-title" aria-describedby="tour-text">
      <div class="tour-head"><span class="tour-icon" data-icon></span><span class="tour-count" data-count></span>
        <button type="button" class="btn btn-ghost btn-icon btn-sm" data-skip aria-label="Close tour">${icons.close}</button></div>
      <h3 id="tour-title" data-title></h3>
      <p id="tour-text" data-text></p>
      <div class="tour-dots" data-dots aria-hidden="true">${steps.map(() => '<i></i>').join('')}</div>
      <div class="tour-actions">
        <button type="button" class="btn btn-ghost btn-sm" data-skip-text>Skip tour</button>
        <span class="spacer"></span>
        <button type="button" class="btn btn-glass btn-sm" data-back>Back</button>
        <button type="button" class="btn btn-primary btn-sm" data-next></button>
      </div>
    </section>`;
  document.body.appendChild(layer);
  document.body.classList.add('tour-open');

  const $ = (s) => layer.querySelector(s);
  const card = $('.tour-card');
  const spot = $('.tour-spot');
  let index = 0;
  let target = null;
  let raf = 0;
  const previousFocus = document.activeElement;

  const place = () => {
    raf = requestAnimationFrame(place);
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const margin = 12;
    const cw = card.offsetWidth;
    const ch = card.offsetHeight;
    if (!target || !target.isConnected) {
      layer.classList.add('no-target');
      spot.style.opacity = '0';
      card.style.left = `${Math.max(margin, (vw - cw) / 2)}px`;
      card.style.top = `${Math.max(margin, (vh - ch) / 2)}px`;
      return;
    }
    layer.classList.remove('no-target');
    const r = target.getBoundingClientRect();
    const pad = 8;
    spot.style.opacity = '1';
    spot.style.left = `${r.left - pad}px`;
    spot.style.top = `${r.top - pad}px`;
    spot.style.width = `${r.width + pad * 2}px`;
    spot.style.height = `${r.height + pad * 2}px`;
    let top = r.bottom + pad + 14;
    if (top + ch > vh - margin) top = r.top - pad - 14 - ch;
    if (top < margin) top = vh - ch - margin;
    const left = Math.min(vw - cw - margin, Math.max(margin, r.left + r.width / 2 - cw / 2));
    card.style.left = `${left}px`;
    card.style.top = `${Math.max(margin, top)}px`;
  };

  const show = (i) => {
    index = i;
    const step = steps[i];
    target = step.target ? resolveTarget(step.target) : null;
    if (target) {
      if (step.scroll === 'top') scrollToTop(false);
      else {
        const r = target.getBoundingClientRect();
        const fixed = getComputedStyle(target.closest('.nav, .tabbar') || target).position === 'fixed';
        if (!fixed && (r.top < 80 || r.bottom > window.innerHeight - 40)) scrollToTarget(target, -120);
      }
    }
    $('[data-icon]').innerHTML = icons[step.icon] || icons.info;
    $('[data-count]').textContent = `${i + 1} of ${steps.length}`;
    $('[data-title]').textContent = step.title;
    $('[data-text]').textContent = step.text;
    $('[data-back]').disabled = i === 0;
    $('[data-next]').innerHTML = i === steps.length - 1 ? `${icons.check} Finish` : `Next ${icons.arrowRight}`;
    layer.querySelectorAll('[data-dots] i').forEach((dot, d) => dot.classList.toggle('on', d === i));
    if (!REDUCED) gsap.fromTo(card, { opacity: 0, y: 10 }, { opacity: 1, y: 0, duration: 0.35, ease: 'expo.out' });
    $('[data-next]').focus({ preventScroll: true });
  };

  const onKey = (e) => {
    if (e.key === 'Escape') finish(false);
    else if (e.key === 'ArrowRight') next();
    else if (e.key === 'ArrowLeft' && index > 0) show(index - 1);
    else if (e.key === 'Tab') {
      const focusable = [...card.querySelectorAll('button:not([disabled])')];
      const at = focusable.indexOf(document.activeElement);
      if (e.shiftKey && at <= 0) {
        e.preventDefault();
        focusable[focusable.length - 1].focus();
      } else if (!e.shiftKey && at === focusable.length - 1) {
        e.preventDefault();
        focusable[0].focus();
      }
    }
  };

  function next() {
    if (index < steps.length - 1) show(index + 1);
    else finish(true);
  }

  function finish(completed) {
    if (active !== api) return;
    active = null;
    cancelAnimationFrame(raf);
    document.removeEventListener('keydown', onKey, true);
    window.removeEventListener('resize', place);
    document.body.classList.remove('tour-open');
    if (profile) markTourSeen(profile, view);
    gsap.to(layer, { opacity: 0, duration: REDUCED ? 0 : 0.25, onComplete: () => layer.remove() });
    previousFocus?.focus?.({ preventScroll: true });
    onFinish?.(completed);
  }

  layer.addEventListener('click', (e) => {
    if (e.target.closest('[data-next]')) next();
    else if (e.target.closest('[data-back]') && index > 0) show(index - 1);
    else if (e.target.closest('[data-skip], [data-skip-text]')) finish(false);
  });
  document.addEventListener('keydown', onKey, true);

  const api = { finish };
  active = api;
  if (!REDUCED) gsap.fromTo(layer, { opacity: 0 }, { opacity: 1, duration: 0.3 });
  show(0);
  place();
  return true;
}

/** Runs the tour for a screen once per user, shortly after the screen has animated in. */
export function autoStartTour(view, profile, { delay = 1600, isConnected = () => true } = {}) {
  if (!shouldAutoStartTour(profile, view)) return null;
  const timer = setTimeout(() => {
    if (!isConnected() || isTourActive() || document.querySelector('.modal-layer') || document.body.classList.contains('account-locked')) return;
    startTour(view, { profile });
  }, delay);
  return () => clearTimeout(timer);
}
